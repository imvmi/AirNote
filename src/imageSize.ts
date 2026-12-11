/** 图片尺寸档位（px）。“中”两张并排正好放得下（正文宽约 804px）。 */
export const IMAGE_SIZES = [
  { label: "小", width: 200 },
  { label: "中", width: 380 },
  { label: "大", width: 640 },
] as const;
/** 与 worker/validation.ts 的宽度范围一致。 */
export const MIN_WIDTH = 100,
  MAX_WIDTH = 1200;
/** 一次加入多张图片时的默认宽度（“中”）。 */
export const MULTI_WIDTH = 380,
  DEFAULT_WIDTH = 640;
/**
 * 图片外框的宽度。图片是行内块，相邻图片能并排；不超过半栏的图片在窄屏上按比例缩小，
 * 两张“中”图在手机上依然并排，不会各占一行。
 */
export function imageFrameWidth(width: unknown) {
  const w = Number(width) || DEFAULT_WIDTH;
  return {
    width: w + "px",
    // 正文宽 804px、每张右侧留 12px：按 (宽+12)/816 的比例缩放，确保两张中图并排放得下。
    maxWidth:
      w <= 400
        ? `calc((100% + 12px) * ${((w + 12) / 816).toFixed(4)} - 12px)`
        : "100%",
  };
}
/** 同上，写成 style 属性字符串，给 Tiptap 节点外层元素用。 */
export function imageFrameCss(width: unknown) {
  const f = imageFrameWidth(width);
  return `width:${f.width};max-width:${f.maxWidth}`;
}
