import type { AppConfig, ClusterVersion } from "../types";

/** "v1.36.2" from a git version such as "v1.36.2-eks-abc"; falls back to major.minor. */
export function displayVersion(
  version: Pick<ClusterVersion, "gitVersion" | "major" | "minor">,
): string {
  const match = /^v?(\d+\.\d+\.\d+)/.exec(version.gitVersion);
  return match ? `v${match[1]}` : `v${version.major}.${version.minor}`;
}

/** "1.34 a 1.37", built from the range the backend reports. */
export function supportedRange(config: Pick<AppConfig, "supportedMin" | "supportedMax">): string {
  return `1.${config.supportedMin} a 1.${config.supportedMax}`;
}
