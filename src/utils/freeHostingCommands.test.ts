import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALWAYS_FREE_VM_SPECS,
  DEFAULT_GITHUB_REPO_URL,
  buildCloudflareQuickTunnelCommand,
  buildGcpFreeVmCreateCommand,
  buildVmInstallAndRunCommand,
  extractGithubSlug,
  extractRepoFolderName,
  normalizeGithubRepoUrl,
} from './freeHostingCommands.ts';

test('normalizeGithubRepoUrl handles empty input, trailing slashes, and missing .git', () => {
  assert.equal(normalizeGithubRepoUrl('   '), DEFAULT_GITHUB_REPO_URL);
  assert.equal(
    normalizeGithubRepoUrl('https://github.com/joaobarbosa784-ctrl/botafiliado/'),
    DEFAULT_GITHUB_REPO_URL,
  );
  assert.equal(
    normalizeGithubRepoUrl('https://github.com/joaobarbosa784-ctrl/botafiliado.git'),
    DEFAULT_GITHUB_REPO_URL,
  );
});

test('extractRepoFolderName and extractGithubSlug parse GitHub URLs safely', () => {
  assert.equal(extractRepoFolderName(DEFAULT_GITHUB_REPO_URL), 'botafiliado');
  assert.equal(
    extractGithubSlug('https://github.com/joaobarbosa784-ctrl/botafiliado/'),
    'joaobarbosa784-ctrl/botafiliado',
  );
  assert.equal(extractGithubSlug('https://gitlab.com/user/repo.git'), null);
});

test('buildGcpFreeVmCreateCommand strictly enforces Always Free GCE parameters', () => {
  const cmd = buildGcpFreeVmCreateCommand();
  assert.match(cmd, /--machine-type=e2-micro/);
  assert.match(cmd, /--zone=us-central1-a/);
  assert.match(cmd, /--boot-disk-type=pd-standard/);
  assert.match(cmd, /--boot-disk-size=25GB/);
  assert.match(cmd, /--image-family=debian-12/);
  assert.match(cmd, /--allow=tcp:3000/);
  assert.ok(cmd.includes(ALWAYS_FREE_VM_SPECS.instanceName));
});

test('buildVmInstallAndRunCommand supports private GitHub repos via gh CLI device flow', () => {
  const cmd = buildVmInstallAndRunCommand(DEFAULT_GITHUB_REPO_URL, 'private', {
    provider: 'gcp',
    enableHttps: false,
  });
  assert.match(cmd, /apt-get install -y -qq git gh curl/);
  assert.match(cmd, /gh auth login -h github\.com -p https -w/);
  assert.match(cmd, /gh repo clone "joaobarbosa784-ctrl\/botafiliado" "botafiliado"/);
  assert.match(cmd, /bash scripts\/setup-free-vm\.sh$/);
});

test('buildVmInstallAndRunCommand supports Oracle Cloud Ubuntu snap fallback and --https', () => {
  const cmd = buildVmInstallAndRunCommand(DEFAULT_GITHUB_REPO_URL, 'private', {
    provider: 'oracle',
  });
  assert.match(cmd, /sudo snap install gh/);
  assert.match(cmd, /bash scripts\/setup-free-vm\.sh --https$/);
});

test('buildVmInstallAndRunCommand supports public repos without gh login', () => {
  const cmd = buildVmInstallAndRunCommand(
    'https://github.com/acme/public-bot',
    'public',
    { provider: 'gcp', enableHttps: true },
  );
  assert.doesNotMatch(cmd, /gh auth login/);
  assert.match(cmd, /git clone "https:\/\/github\.com\/acme\/public-bot\.git" "public-bot"/);
  assert.match(cmd, /bash scripts\/setup-free-vm\.sh --https$/);
});

test('buildCloudflareQuickTunnelCommand uses cloudflared container and extracts HTTPS URL', () => {
  const cmd = buildCloudflareQuickTunnelCommand();
  assert.match(cmd, /cloudflare\/cloudflared:latest/);
  assert.match(cmd, /http:\/\/127\.0\.0\.1:3000/);
  assert.match(cmd, /trycloudflare\\\.com/);
});
