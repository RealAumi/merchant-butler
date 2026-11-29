import { describe, expect, it } from "vite-plus/test";
import { coercePayload, employeePreview, scrubInternalIds } from "./preview.ts";

describe("employeePreview", () => {
  it("passes through a human sentence", () => {
    expect(employeePreview("1 星差评 · 红烧牛肉面")).toBe("1 星差评 · 红烧牛肉面");
  });

  it("never shows a raw review id", () => {
    expect(employeePreview("dev-review-wang-noodle-1795944979754")).toBe("正在输入…");
    expect(scrubInternalIds("dev-review-wang-noodle-1795944979754")).toBe("");
  });

  it("strips an id mixed into a sentence", () => {
    expect(employeePreview("交接 dev-review-wang-noodle-123456789 请回复")).toBe("交接 请回复");
  });

  it("strips a review id from a tool confirmation", () => {
    expect(scrubInternalIds("已回复评价 dev-review-wang-noodle-1796038366618")).toBe("已回复评价");
  });
});

describe("coercePayload", () => {
  it("turns edited amount and stock into numbers", () => {
    expect(coercePayload({ name: "回客券", amount: "20", stock: "40" })).toEqual({
      name: "回客券",
      amount: 20,
      stock: 40,
    });
  });
});
