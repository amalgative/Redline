import { saveTaggedCopy, type TagOptions, type TagRefusal, type TaggedCopy } from "./tagDocument.ts";

export interface AutoTagRequest {
  id: number;
  bytes: ArrayBuffer;
  opts: TagOptions;
}

export type AutoTagResponse =
  | { id: number; result: { ok: true; copy: TaggedCopy } | { ok: false; refusal: TagRefusal } }
  | { id: number; error: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<AutoTagRequest>) => void) | null;
  postMessage: (m: AutoTagResponse) => void;
};

ctx.onmessage = async (e) => {
  const { id, bytes, opts } = e.data;
  try {
    const result = await saveTaggedCopy(bytes, opts);
    ctx.postMessage({ id, result });
  } catch (err) {
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
