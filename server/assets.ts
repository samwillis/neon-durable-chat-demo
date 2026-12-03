import { createS3ChunkStorage } from "@neon/durable-streams/s3";
import { required } from "./db";
export const WEB_BUCKET = "durable-chat-web";
const store = createS3ChunkStorage({
  endpoint: required("AWS_ENDPOINT_URL_S3"),
  region: required("AWS_REGION"),
  bucket: WEB_BUCKET,
  maxConcurrentRequests: 4,
  maxQueuedRequests: 16,
});
const cache = new Map<string, Buffer>();
let cachedBytes = 0;
const types: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
};
/** Old hashed assets stay available while Functions from two deployments overlap. */
export async function storedAsset(
  path: string,
  signal?: AbortSignal,
): Promise<Response | null> {
  if (
    !/^\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(js|css|woff2)$/.test(path)
  )
    return null;
  let bytes = cache.get(path);
  if (!bytes) {
    try {
      bytes = await store.get(path.slice(1), 4 * 1024 * 1024, signal);
    } catch (error) {
      if (error instanceof Error && error.name === "ChunkNotFoundError")
        return null;
      throw error;
    }
    while (cachedBytes + bytes.length > 8 * 1024 * 1024 && cache.size) {
      const key = cache.keys().next().value!;
      cachedBytes -= cache.get(key)!.length;
      cache.delete(key);
    }
    const previous = cache.get(path);
    if (previous) cachedBytes -= previous.length;
    cache.set(path, bytes);
    cachedBytes += bytes.length;
  }
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "Content-Type": types[path.split(".").at(-1)!],
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
export function closeAssets() {
  store.close();
}
