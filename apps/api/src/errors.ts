import { ScheduleResolutionError, SynthesisError } from '@weather/core';
import type { ApiErrorResponse } from '@weather/shared';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { DatabaseError } from './db/index.js';
import { EinkControlError } from './services/eink/index.js';
import { KindleControlError } from './services/kindle-controller.js';

export class ApiError extends Error {
  readonly statusCode: ContentfulStatusCode;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    statusCode: ContentfulStatusCode,
    code: string,
    message: string,
    options?: { details?: unknown; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
  }
}

interface ZodIssueLike {
  path: Array<string | number>;
  message: string;
}

function isZodErrorLike(error: unknown): error is { name: string; issues: ZodIssueLike[] } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name: unknown }).name === 'ZodError' &&
    'issues' in error &&
    Array.isArray((error as { issues: unknown }).issues)
  );
}

function formatZodIssues(issues: readonly ZodIssueLike[]): Array<{ path: string; message: string }> {
  return issues.map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.message,
  }));
}

export interface MappedHttpError {
  statusCode: ContentfulStatusCode;
  body: ApiErrorResponse;
}

export function mapErrorToHttpResponse(error: unknown): MappedHttpError {
  if (error instanceof ApiError) {
    return {
      statusCode: error.statusCode,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      },
    };
  }

  if (error instanceof DatabaseError) {
    if (error.code === 'INVALID_INPUT') {
      return {
        statusCode: 400,
        body: { error: { code: error.code, message: error.message } },
      };
    }
    if (error.code === 'NOT_FOUND') {
      return {
        statusCode: 404,
        body: { error: { code: error.code, message: error.message } },
      };
    }
    if (error.code === 'DUPLICATE_RECORD') {
      return {
        statusCode: 409,
        body: { error: { code: error.code, message: error.message } },
      };
    }
  }

  if (error instanceof ScheduleResolutionError) {
    return {
      statusCode: 400,
      body: { error: { code: error.code, message: error.message } },
    };
  }

  if (error instanceof EinkControlError) {
    const statusCode: ContentfulStatusCode =
      error.code === 'EINK_HOST_NOT_ALLOWED' ||
      error.code === 'EINK_INVALID_CONFIG' ||
      error.code === 'EINK_PREFLIGHT_FAILED' ||
      error.code === 'EINK_OPERATION_NOT_SUPPORTED' ||
      error.code === 'KINDLE_HOST_NOT_ALLOWED' ||
      error.code === 'KINDLE_INVALID_CONFIG'
        ? 400
        : error.code === 'EINK_SSH_ERROR' || error.code === 'KINDLE_SSH_ERROR'
          ? 502
          : 503;
    const details: Record<string, unknown> = {
      ...(error.details ?? {}),
    };
    if (error.host !== undefined) {
      details.host = error.host;
    }
    if (error.deviceId !== undefined) {
      details.deviceId = error.deviceId;
    }
    return {
      statusCode,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(Object.keys(details).length > 0 ? { details } : {}),
        },
      },
    };
  }

  if (error instanceof KindleControlError) {
    const statusCode: ContentfulStatusCode =
      error.code === 'KINDLE_HOST_NOT_ALLOWED' || error.code === 'KINDLE_INVALID_CONFIG'
        ? 400
        : error.code === 'KINDLE_SSH_ERROR'
          ? 502
          : 503;
    return {
      statusCode,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.host !== undefined ? { details: { host: error.host } } : {}),
        },
      },
    };
  }

  if (error instanceof SynthesisError) {
    if (error.code === 'INVALID_TIME_RANGE') {
      return {
        statusCode: 400,
        body: { error: { code: error.code, message: error.message } },
      };
    }
    if (error.failedProviders.length > 0) {
      return {
        statusCode: 502,
        body: {
          error: {
            code: 'UPSTREAM_PROVIDER_ERROR',
            message: error.message,
            details: { failedProviders: error.failedProviders },
          },
        },
      };
    }
    return {
      statusCode: 503,
      body: {
        error: {
          code: error.code,
          message: error.message,
        },
      },
    };
  }

  if (isZodErrorLike(error)) {
    const issues = formatZodIssues(error.issues);
    return {
      statusCode: 400,
      body: {
        error: {
          code: 'VALIDATION_ERROR',
          message: issues.map((item) => `${item.path}: ${item.message}`).join('; ') || 'Validation failed',
          details: { issues },
        },
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: error instanceof Error ? error.message : 'Unexpected internal error',
      },
    },
  };
}

interface SafeParseSchema<T> {
  safeParse(input: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: ZodIssueLike[] } };
}

export async function parseJsonBody<T>(c: Context, schema: SafeParseSchema<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (cause) {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON', { cause });
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = formatZodIssues(parsed.error.issues);
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      issues.map((item) => `${item.path}: ${item.message}`).join('; ') || 'Invalid request payload',
      { details: { issues } },
    );
  }

  return parsed.data;
}

export async function parseOptionalJsonBody<T>(
  c: Context,
  schema: SafeParseSchema<T>,
): Promise<T> {
  const rawText = await c.req.text();
  let raw: unknown = {};
  if (rawText.trim() !== '') {
    try {
      raw = JSON.parse(rawText);
    } catch (cause) {
      throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON', { cause });
    }
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = formatZodIssues(parsed.error.issues);
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      issues.map((item) => `${item.path}: ${item.message}`).join('; ') || 'Invalid request payload',
      { details: { issues } },
    );
  }

  return parsed.data;
}
