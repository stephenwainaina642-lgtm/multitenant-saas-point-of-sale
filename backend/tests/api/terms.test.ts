import { describe, it, expect } from "vitest";
import { termsError } from "../../src/lib/terms.js";

describe("accepting the Terms when creating an account", () => {
  it("is required unless an operator switches it off", () => {
    expect(termsError({}, {})).toContain("accept");
    expect(termsError({ acceptTerms: "yes" }, {})).toContain("accept");
    expect(termsError({ acceptTerms: false }, {})).toContain("accept");
    expect(termsError(null, {})).toContain("accept");
    expect(termsError({ acceptTerms: true }, {})).toBeNull();
    expect(termsError({}, { REQUIRE_TERMS_ACCEPTANCE: "false" })).toBeNull();
  });
});
