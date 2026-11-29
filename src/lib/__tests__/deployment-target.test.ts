import { describe, expect, test } from "bun:test";
import { classifyDeployment, DEPLOYMENT_TARGETS, describeDeployment, deploymentSlug } from "../deployment-target";
import { resolveConvexUrl } from "../convex-url";

const DEV = `https://${DEPLOYMENT_TARGETS.dev}.convex.cloud`;
const PROD = `https://${DEPLOYMENT_TARGETS.prod}.convex.cloud`;

describe("deployment target", () => {
  test("dev and prod slugs are the ones this app is allowed to use", () => {
    expect(DEPLOYMENT_TARGETS).toEqual({ dev: "pastel-pelican-634", prod: "flexible-frog-776" });
  });

  test("classifies dev and prod, including the .convex.site origin", () => {
    expect(classifyDeployment(DEV)).toEqual({ slug: "pastel-pelican-634", environment: "dev" });
    expect(classifyDeployment(PROD)).toEqual({ slug: "flexible-frog-776", environment: "prod" });
    expect(classifyDeployment("https://flexible-frog-776.convex.site")).toEqual({
      slug: "flexible-frog-776",
      environment: "prod",
    });
  });

  test("a deployment other than dev or prod is unrecognised, never labelled dev or prod", () => {
    const foreign = "https://some-other-123.convex.cloud";
    expect(classifyDeployment(foreign)).toBeUndefined();
    expect(describeDeployment(foreign)).toBe("some-other-123 · unrecognised");
  });

  test("unknown hosts are not classified as dev or prod", () => {
    expect(deploymentSlug("https://example.com")).toBeUndefined();
    expect(describeDeployment(undefined)).toBe("not configured");
  });
});

describe("resolveConvexUrl", () => {
  test("accepts dev and prod", () => {
    expect(resolveConvexUrl(DEV)).toBe(DEV);
    expect(resolveConvexUrl(` ' ${PROD} ' `)).toBe(PROD);
  });
});
