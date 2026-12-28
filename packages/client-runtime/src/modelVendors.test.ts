import type { ModelVendorModel } from "@t3tools/contracts/modelVendor";
import { describe, expect, it } from "vite-plus/test";

import {
  initialVendorModels,
  instanceModelVendor,
  offeredModelVendors,
  searchVendorModels,
  toggleVendorModel,
  vendorModelDetail,
  withPickedFirst,
} from "./modelVendors.ts";

const model = (slug: string, extra: Partial<ModelVendorModel> = {}): ModelVendorModel => ({
  slug,
  name: slug,
  ...extra,
});

describe("model vendors", () => {
  it("offers vendors only where the server can add them", () => {
    expect(offeredModelVendors({ modelVendors: true }, undefined).map(({ id }) => id)).toEqual([
      "openrouter",
      "deepseek",
    ]);
    const current = { modelVendors: true, supportedModelVendors: ["opencode"] } as const;
    expect(offeredModelVendors(current, undefined).map(({ id }) => id)).toEqual(["opencode"]);
    expect(offeredModelVendors({}, undefined)).toEqual([]);
  });

  it("finds a model by any words of its name or slug", () => {
    const models = [model("maker/coder-pro", { name: "Maker: Coder Pro" }), model("other/chat")];
    expect(searchVendorModels(models, "pro maker").map(({ slug }) => slug)).toEqual([
      "maker/coder-pro",
    ]);
    expect(searchVendorModels(models, "  ")).toHaveLength(2);
  });

  it("lists the models already picked on top", () => {
    expect(
      withPickedFirst([model("a"), model("b"), model("c")], ["c"]).map(({ slug }) => slug),
    ).toEqual(["c", "a", "b"]);
  });

  it("keeps the first pick first, since new chats start on it", () => {
    expect(toggleVendorModel(toggleVendorModel(["a"], "b"), "a")).toEqual(["b"]);
    expect(toggleVendorModel(["a"], "b")).toEqual(["a", "b"]);
  });

  it("starts from the saved models, or from a short list's every model", () => {
    const short = [model("a"), model("b")];
    expect(initialVendorModels(short, ["b", "gone"])).toEqual(["b"]);
    expect(initialVendorModels(short, [])).toEqual(["a", "b"]);
    expect(
      initialVendorModels(
        ["a", "b", "c", "d", "e"].map((slug) => model(slug)),
        [],
      ),
    ).toEqual([]);
  });

  it("describes size and price, and leaves out what the list doesn't say", () => {
    const detail = (extra: Partial<ModelVendorModel>) => vendorModelDetail(model("a", extra), "en");
    expect(detail({ contextWindowTokens: 262_144, inputPrice: 0.3, outputPrice: 1.2 })).toBe(
      "262K context · $0.30 in, $1.20 out per million tokens",
    );
    expect(detail({ inputPrice: 0, outputPrice: 0 })).toBe("Free");
    expect(detail({})).toBe("");
  });

  it("knows a vendor's instance from the person's own Claude", () => {
    expect(instanceModelVendor({ config: { vendor: "deepseek" } })).toBe("deepseek");
    expect(instanceModelVendor({ config: { homePath: "" } })).toBeUndefined();
  });
});
