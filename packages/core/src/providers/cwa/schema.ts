import { z } from 'zod';

/**
 * CWA F-C0032-001（一般天氣預報—今明 36 小時天氣預報）原始回應 Zod Schema。
 * 執行期嚴格驗證上游結構，避免欄位異動造成靜默錯誤。
 */
export const CwaParameterSchema = z.object({
  parameterName: z.string().min(1),
  parameterValue: z.string().optional(),
  parameterUnit: z.string().optional(),
});

export const CwaTimeSlotSchema = z.object({
  startTime: z.string().min(1),
  endTime: z.string().min(1),
  parameter: CwaParameterSchema,
});

export const CwaWeatherElementSchema = z.object({
  elementName: z.string().min(1),
  time: z.array(CwaTimeSlotSchema).min(1),
});

export const CwaLocationSchema = z.object({
  locationName: z.string().min(1),
  weatherElement: z.array(CwaWeatherElementSchema).min(1),
});

export const Cwa36HourResponseSchema = z.object({
  success: z.union([z.literal('true'), z.literal(true)]),
  result: z
    .object({
      resource_id: z.string().min(1),
    })
    .optional(),
  records: z.object({
    datasetDescription: z.string().optional(),
    location: z.array(CwaLocationSchema),
  }),
});

export type CwaParameter = z.infer<typeof CwaParameterSchema>;
export type CwaTimeSlot = z.infer<typeof CwaTimeSlotSchema>;
export type CwaWeatherElement = z.infer<typeof CwaWeatherElementSchema>;
export type CwaLocation = z.infer<typeof CwaLocationSchema>;
export type Cwa36HourResponse = z.infer<typeof Cwa36HourResponseSchema>;

/**
 * CWA F-D0047-001 ~ F-D0047-087（臺灣各縣市鄉鎮未來 3 天逐 3 小時／未來 1 週逐 12 小時天氣預報）
 * 原始回應 Zod Schema（依實測 CWA Open Data PascalCase JSON 結構定義）。
 */
export const CwaTownshipElementValueSchema = z.record(z.string(), z.string());

export const CwaTownshipTimeSlotSchema = z
  .object({
    DataTime: z.string().min(1).optional(),
    StartTime: z.string().min(1).optional(),
    EndTime: z.string().min(1).optional(),
    ElementValue: z.array(CwaTownshipElementValueSchema).min(1),
  })
  .refine(
    (slot) =>
      slot.DataTime !== undefined || (slot.StartTime !== undefined && slot.EndTime !== undefined),
    {
      message: 'CWA F-D0047 time slot must provide DataTime or both StartTime and EndTime',
    },
  );

export const CwaTownshipWeatherElementSchema = z.object({
  ElementName: z.string().min(1),
  Time: z.array(CwaTownshipTimeSlotSchema),
});

export const CwaTownshipLocationSchema = z.object({
  LocationName: z.string().min(1),
  Geocode: z.string().optional(),
  Latitude: z.string().optional(),
  Longitude: z.string().optional(),
  WeatherElement: z.array(CwaTownshipWeatherElementSchema).min(1),
});

export const CwaTownshipLocationsGroupSchema = z.object({
  DatasetDescription: z.string().optional(),
  LocationsName: z.string().min(1),
  Dataid: z.string().optional(),
  Location: z.array(CwaTownshipLocationSchema),
});

export const CwaTownshipResponseSchema = z.object({
  success: z.union([z.literal('true'), z.literal(true)]),
  result: z
    .object({
      resource_id: z.string().min(1),
    })
    .optional(),
  records: z.object({
    Locations: z.array(CwaTownshipLocationsGroupSchema).min(1),
  }),
});

export type CwaTownshipElementValue = z.infer<typeof CwaTownshipElementValueSchema>;
export type CwaTownshipTimeSlot = z.infer<typeof CwaTownshipTimeSlotSchema>;
export type CwaTownshipWeatherElement = z.infer<typeof CwaTownshipWeatherElementSchema>;
export type CwaTownshipLocation = z.infer<typeof CwaTownshipLocationSchema>;
export type CwaTownshipLocationsGroup = z.infer<typeof CwaTownshipLocationsGroupSchema>;
export type CwaTownshipResponse = z.infer<typeof CwaTownshipResponseSchema>;
