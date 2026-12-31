/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { FOLDER_ICON_SIZE } from "moz-src:///browser/components/zoar/workspaces/WorkspaceSchema.sys.mjs";

const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_SOURCE_DIMENSION = 512;
const HTML_NS = "http://www.w3.org/1999/xhtml";
const displayedIcons = new WeakMap();

function pngChunks(bytes, view) {
  if (
    bytes.length < 33 ||
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(4) !== 0x0d0a1a0a ||
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== 0x49484452
  ) {
    return null;
  }
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const retained = [bytes.subarray(0, 8)];
  for (let offset = 8; offset <= bytes.length - 12;) {
    const end = offset + 12 + view.getUint32(offset);
    if (end > bytes.length) {
      break;
    }
    const type = view.getUint32(offset + 4);
    switch (type) {
      case 0x49484452: // IHDR
      case 0x504c5445: // PLTE
      case 0x49444154: // IDAT
      case 0x74524e53: // tRNS
        retained.push(bytes.subarray(offset, end));
        break;
      case 0x49454e44: // IEND
        return { width, height, parts: [...retained, bytes.subarray(offset, end)], type: "image/png" };
      default:
        // The critical-bit convention lets us reject unsupported formats and
        // discard compressed metadata and animation chunks before decoding.
        if ((bytes[offset + 4] & 0x20) === 0) {
          return null;
        }
    }
    offset = end;
  }
  return null;
}

function jpegDimensions(bytes, view) {
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) {
    return null;
  }
  let dimensions = null;
  for (let offset = 2; offset < bytes.length;) {
    if (bytes[offset++] !== 0xff) {
      return null;
    }
    while (bytes[offset] === 0xff) {
      offset++;
    }
    if (offset + 3 > bytes.length) {
      return null;
    }
    const marker = bytes[offset++];
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) {
      return null;
    }
    if (marker === 0xda) {
      return dimensions;
    }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (dimensions || length < 8 || bytes[offset + 2] !== 8) {
        return null;
      }
      dimensions = {
        width: view.getUint16(offset + 5),
        height: view.getUint16(offset + 3),
        type: "image/jpeg",
        parts: [bytes],
      };
    }
    offset += length;
  }
  return null;
}

export async function normalizeFolderImage(file, doc) {
  if (!file || file.size <= 0 || file.size > MAX_SOURCE_BYTES) {
    throw new Error("Invalid folder image");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_SOURCE_BYTES) {
    throw new Error("Invalid folder image");
  }
  const view = new DataView(bytes.buffer);
  const image = pngChunks(bytes, view) ?? jpegDimensions(bytes, view);
  if (!image || ![image.width, image.height].every(
    size => size > 0 && size <= MAX_SOURCE_DIMENSION
  )) {
    throw new Error("Invalid folder image");
  }

  const win = doc.defaultView;
  const bitmap = await win.createImageBitmap(new win.Blob(image.parts, { type: image.type }));
  try {
    if (bitmap.width > MAX_SOURCE_DIMENSION || bitmap.height > MAX_SOURCE_DIMENSION) {
      throw new Error("Invalid folder image");
    }
    const canvas = doc.createElementNS(HTML_NS, "canvas");
    canvas.width = canvas.height = FOLDER_ICON_SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    const scale = FOLDER_ICON_SIZE / Math.max(bitmap.width, bitmap.height);
    const w = bitmap.width * scale;
    const h = bitmap.height * scale;
    ctx.drawImage(bitmap, (FOLDER_ICON_SIZE - w) / 2, (FOLDER_ICON_SIZE - h) / 2, w, h);
    const pixels = ctx.getImageData(0, 0, FOLDER_ICON_SIZE, FOLDER_ICON_SIZE).data;
    return "rgba:" + new Uint8Array(pixels.buffer).toBase64();
  } finally {
    bitmap.close();
  }
}

export async function chooseFolderImage(doc) {
  const [title, filter] = await doc.l10n.formatValues([
    { id: "zoar-atlas-folder-icon-file" },
    { id: "zoar-atlas-folder-icon-filter" },
  ]);
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(doc.defaultView.browsingContext, title, Ci.nsIFilePicker.modeOpen);
  picker.appendFilter(filter, "*.png; *.jpg; *.jpeg");
  picker.addToRecentDocs = false;
  const outcome = await new Promise(resolve => picker.open(resolve));
  if (outcome !== Ci.nsIFilePicker.returnOK) {
    return null;
  }
  if (
    !picker.file?.isFile() ||
    picker.fileURL?.scheme !== "file" ||
    new URL(picker.fileURL.spec).hostname
  ) {
    throw new Error("Invalid folder image");
  }
  return picker.domFileOrDirectory;
}

export function showFolderIcon(node, value) {
  const icon = value || "";
  if ((displayedIcons.get(node) ?? "") === icon) {
    return;
  }
  displayedIcons.set(node, icon);
  node.replaceChildren();
  node.toggleAttribute("data-atlas-custom-icon", Boolean(icon));
  if (icon.startsWith("emoji:")) {
    node.textContent = icon.slice(6);
  } else if (icon.startsWith("rgba:")) {
    const doc = node.ownerDocument;
    const canvas = doc.createElementNS(HTML_NS, "canvas");
    canvas.width = canvas.height = FOLDER_ICON_SIZE;
    const pixels = Uint8Array.fromBase64(icon.slice(5));
    const image = new doc.defaultView.ImageData(new Uint8ClampedArray(pixels.buffer), FOLDER_ICON_SIZE);
    canvas.getContext("2d").putImageData(image, 0, 0);
    node.append(canvas);
  }
}
