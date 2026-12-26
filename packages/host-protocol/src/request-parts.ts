export const REQUEST_BODY_LIMIT = 4 * 1024 * 1024;
export const REQUEST_PART_BYTES = 512 * 1024;
export const REQUEST_PARTS_PATH = '/botharness-device/api/botharness/attachment/upload';

export function acceptsRequestParts(path: string): boolean {
  return path.split('?', 1)[0] === REQUEST_PARTS_PATH;
}
