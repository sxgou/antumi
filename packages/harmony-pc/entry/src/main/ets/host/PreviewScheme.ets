import { fileIo as fs } from '@kit.CoreFileKit';
import { filePreviewPath, isPreviewUrl as ruleIsPreviewUrl, previewHeaders, previewMimeType } from './FilePreview';

// The page names a local file as antumi-preview://file/<escaped path>; the answer is its bytes and
// type. WebResourceResponse is the ArkUI global declared beside Web.

// The same ceiling desktop main applies: a preview is a glance, not a way to hand the page a
// multi-gigabyte buffer.
const MAX_BYTES = 32 * 1024 * 1024;

export function isPreviewUrl(url: string): boolean {
  return ruleIsPreviewUrl(url);
}

export function filePreviewResponse(url: string): WebResourceResponse | null {
  const path = filePreviewPath(url);
  if (path === null) return null;
  let size = 0;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    size = stat.size;
  } catch (error) {
    // A missing or unreadable file is not a response the page can use.
    return null;
  }
  // A file that vanishes between stat and open, or opens and fails to read, is not a response the
  // page can use either; the handle closes whatever happened to it.
  let bytes = new ArrayBuffer(0);
  let file: fs.File | null = null;
  try {
    file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    bytes = new ArrayBuffer(size);
    fs.readSync(file.fd, bytes);
  } catch (error) {
    return null;
  } finally {
    if (file !== null) {
      try {
        fs.closeSync(file);
      } catch (error) {
        // An already-broken handle; nothing left to close.
      }
    }
  }
  const response = new WebResourceResponse();
  response.setResponseData(bytes);
  response.setResponseMimeType(previewMimeType(path));
  response.setResponseHeader(previewHeaders());
  response.setResponseCode(200);
  return response;
}
