export type CloudFormationTrustedTemplate = { url: string; sha256: string }

export const CLOUD_FORMATION_TRUSTED_LINKS_AND_HASHES = [
  {
    url: 'https://s3.us-west-2.amazonaws.com/assets.lighter.xyz/fe/strategies-cloudformation/server-1-1-1.yaml',
    sha256: 'fe85b17d4eddc867f81d9fb9fc4853940885ce7aa8650072e01b58820a1f5812',
  },
] as const satisfies readonly [CloudFormationTrustedTemplate, ...CloudFormationTrustedTemplate[]]

export const STRATEGIES_SERVER_CLOUD_FORMATION_TEMPLATE: CloudFormationTrustedTemplate =
  CLOUD_FORMATION_TRUSTED_LINKS_AND_HASHES.at(-1) ?? CLOUD_FORMATION_TRUSTED_LINKS_AND_HASHES[0]
