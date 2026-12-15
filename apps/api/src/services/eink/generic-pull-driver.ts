import { getEinkDriverCapabilities } from '@weather/shared';
import {
  EinkControlError,
  type EinkDeviceDriver,
  type EinkDriverContext,
  type EinkDriverPullStartConfig,
} from './eink-driver.js';

export class GenericPullDriver implements EinkDeviceDriver {
  readonly type = 'generic-pull' as const;
  readonly capabilities = getEinkDriverCapabilities('generic-pull');
  readonly defaultFbinkBin = '';
  readonly defaultRemoteDir = '';

  private unsupported(operation: string, ctx: EinkDriverContext): never {
    throw new EinkControlError(
      'EINK_OPERATION_NOT_SUPPORTED',
      `Operation "${operation}" is not supported for generic-pull device "${ctx.device.id}" (use GET /api/render/eink.png?deviceId=${ctx.device.id}&mode=pull instead)`,
      { deviceId: ctx.device.id },
    );
  }

  async getStatus(ctx: EinkDriverContext): Promise<never> {
    this.unsupported('status', ctx);
  }

  async pushPng(ctx: EinkDriverContext): Promise<never> {
    this.unsupported('push', ctx);
  }

  async enterKiosk(ctx: EinkDriverContext): Promise<never> {
    this.unsupported('kiosk', ctx);
  }

  async restore(ctx: EinkDriverContext): Promise<never> {
    this.unsupported('restore', ctx);
  }

  async setLight(ctx: EinkDriverContext): Promise<never> {
    this.unsupported('light', ctx);
  }

  async startPullMode(ctx: EinkDriverContext, _config: EinkDriverPullStartConfig): Promise<never> {
    this.unsupported('pull/start', ctx);
  }

  async stopPullModeImmediate(ctx: EinkDriverContext): Promise<never> {
    this.unsupported('pull/stop (immediate SSH)', ctx);
  }
}
