/**
 * Which backend every frontend surface is allowed to talk to.
 *
 * Two Convex deployments exist for this app: `pastel-pelican-634` (dev) and
 * `flexible-frog-776` (production). Everything this frontend reads or posts
 * belongs to one of them; this file is the single list that says so.
 *
 * The list is enforced where it matters — the label an operator sees and the
 * CI build that must agree with the deployment being deployed to. A URL that
 * is not one of the two is reported as such (`classifyDeployment` → undefined)
 * instead of being silently presented as dev or prod.
 */

export const DEPLOYMENT_TARGETS = {
  dev: "pastel-pelican-634",
  prod: "flexible-frog-776",
} as const;

export type Environment = keyof typeof DEPLOYMENT_TARGETS;

/** `https://pastel-pelican-634.convex.cloud` → `pastel-pelican-634`. */
export function deploymentSlug(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const match = /^https?:\/\/([a-z0-9-]+)\.convex\.(?:cloud|site)\/?$/i.exec(url.trim());
  return match?.[1]?.toLowerCase();
}

export interface DeploymentTarget {
  slug: string;
  environment: Environment;
}

/** Classify a URL; undefined unless it is this app's dev or prod deployment. */
export function classifyDeployment(url: string | undefined): DeploymentTarget | undefined {
  const slug = deploymentSlug(url);
  if (!slug) return undefined;
  for (const [environment, name] of Object.entries(DEPLOYMENT_TARGETS) as [Environment, string][]) {
    if (name === slug) return { slug, environment };
  }
  return undefined;
}

/** Human label for the settings/keys surface: "pastel-pelican-634 · dev". */
export function describeDeployment(url: string | undefined): string {
  const slug = deploymentSlug(url);
  if (!slug) return "not configured";
  const target = classifyDeployment(url);
  return target ? `${target.slug} · ${target.environment}` : `${slug} · unrecognised`;
}
