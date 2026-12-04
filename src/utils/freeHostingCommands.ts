export const DEFAULT_GITHUB_REPO_URL =
  'https://github.com/joaobarbosa784-ctrl/botafiliado.git';

export const ALWAYS_FREE_VM_SPECS = {
  instanceName: 'bot-afiliado-24h',
  zone: 'us-central1-a',
  machineType: 'e2-micro',
  diskSizeGb: 25,
  diskType: 'pd-standard',
  imageFamily: 'debian-12',
  imageProject: 'debian-cloud',
  firewallRuleName: 'allow-bot-afiliado-3000',
  networkTag: 'bot-afiliado-web',
} as const;

export type RepoVisibility = 'private' | 'public';
export type FreeCloudProvider = 'gcp' | 'oracle';

export interface VmInstallCommandOptions {
  provider?: FreeCloudProvider;
  enableHttps?: boolean;
}

export function normalizeGithubRepoUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return DEFAULT_GITHUB_REPO_URL;
  }

  // Strip trailing slashes so github.com/user/repo/ turns into .../repo.git cleanly
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
  if (
    /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+$/i.test(withoutTrailingSlash) &&
    !withoutTrailingSlash.endsWith('.git')
  ) {
    return `${withoutTrailingSlash}.git`;
  }

  return withoutTrailingSlash;
}

export function extractRepoFolderName(repoUrl: string): string {
  const normalized = normalizeGithubRepoUrl(repoUrl);
  const lastSegment = normalized.split('/').pop() ?? '';
  const cleaned = lastSegment.replace(/\.git$/i, '').replace(/[^a-zA-Z0-9._-]/g, '');
  return cleaned || 'botafiliado';
}

export function extractGithubSlug(repoUrl: string): string | null {
  const normalized = normalizeGithubRepoUrl(repoUrl);
  const match = normalized.match(/^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
  return match?.[1] ?? null;
}

export function buildGcpFreeVmCreateCommand(): string {
  const s = ALWAYS_FREE_VM_SPECS;
  return [
    `gcloud compute firewall-rules describe ${s.firewallRuleName} >/dev/null 2>&1 || gcloud compute firewall-rules create ${s.firewallRuleName} --allow=tcp:3000 --target-tags=${s.networkTag} --description="Painel Bot Afiliado porta 3000"`,
    `gcloud compute instances describe ${s.instanceName} --zone=${s.zone} >/dev/null 2>&1 || gcloud compute instances create ${s.instanceName} --zone=${s.zone} --machine-type=${s.machineType} --boot-disk-size=${s.diskSizeGb}GB --boot-disk-type=${s.diskType} --image-family=${s.imageFamily} --image-project=${s.imageProject} --tags=${s.networkTag}`,
    `gcloud compute ssh ${s.instanceName} --zone=${s.zone}`,
  ].join(' && \\\n');
}

export function buildVmInstallAndRunCommand(
  repoInput: string,
  visibility: RepoVisibility = 'private',
  options: VmInstallCommandOptions = {},
): string {
  const provider: FreeCloudProvider = options.provider ?? 'gcp';
  const enableHttps = options.enableHttps ?? provider === 'oracle';
  const repoUrl = normalizeGithubRepoUrl(repoInput);
  const folder = extractRepoFolderName(repoUrl);
  const githubSlug = extractGithubSlug(repoUrl);
  const setupScriptCall = enableHttps
    ? 'bash scripts/setup-free-vm.sh --https'
    : 'bash scripts/setup-free-vm.sh';

  if (visibility === 'private' && githubSlug) {
    const installDeps =
      provider === 'oracle'
        ? 'sudo apt-get update -qq && sudo apt-get install -y -qq git curl && (command -v gh >/dev/null 2>&1 || sudo apt-get install -y -qq gh || sudo snap install gh)'
        : 'sudo apt-get update -qq && sudo apt-get install -y -qq git gh curl';

    return [
      installDeps,
      'gh auth status >/dev/null 2>&1 || gh auth login -h github.com -p https -w',
      'gh auth setup-git',
      `if [ -d "${folder}/.git" ]; then git -C "${folder}" pull --ff-only; else gh repo clone "${githubSlug}" "${folder}"; fi`,
      `cd "${folder}" && ${setupScriptCall}`,
    ].join(' && \\\n');
  }

  return [
    'sudo apt-get update -qq && sudo apt-get install -y -qq git curl',
    `if [ -d "${folder}/.git" ]; then git -C "${folder}" pull --ff-only; else git clone "${repoUrl}" "${folder}"; fi`,
    `cd "${folder}" && ${setupScriptCall}`,
  ].join(' && \\\n');
}

export function buildCloudflareQuickTunnelCommand(): string {
  return [
    'sudo docker rm -f bot-https >/dev/null 2>&1 || true',
    'sudo docker run -d --name bot-https --restart unless-stopped --network host cloudflare/cloudflared:latest tunnel --no-autoupdate --url http://127.0.0.1:3000',
    "sleep 5 && sudo docker logs bot-https 2>&1 | grep -oE 'https://[a-z0-9-]+\\.trycloudflare\\.com' | head -n 1",
  ].join(' && \\\n');
}
