#!/usr/bin/env bash
set -euo pipefail

# Setup idempotente para rodar o Bot Afiliado 24h em VMs gratuitas
# Compatível com Google Cloud e2-micro Always Free e Oracle Cloud Always Free (Debian/Ubuntu, x86_64 e ARM64).

ENABLE_HTTPS=false
for arg in "$@"; do
  case "$arg" in
    --https)
      ENABLE_HTTPS=true
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_DIR}"

if [ ! -f "${PROJECT_DIR}/docker-compose.yml" ] || [ ! -f "${PROJECT_DIR}/Dockerfile" ]; then
  echo "Erro: execute este script dentro do repositório do projeto (docker-compose.yml não encontrado)."
  exit 1
fi

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Erro: este script precisa de permissões root ou sudo."
    exit 1
  fi
}

echo "[1/5] Verificando memória Swap (essencial para builds em VMs de 1 GB RAM)..."
CURRENT_SWAP_MB=$(free -m | awk '/^Swap:/ {print $2}')
if [ "${CURRENT_SWAP_MB:-0}" -lt 1500 ]; then
  if [ ! -f /swapfile ]; then
    echo " -> Criando arquivo de Swap de 2 GB em /swapfile..."
    run_root fallocate -l 2G /swapfile 2>/dev/null || run_root dd if=/dev/zero of=/swapfile bs=1M count=2048 status=progress
    run_root chmod 600 /swapfile
    run_root mkswap /swapfile
  fi
  run_root swapon /swapfile || true
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' | run_root tee -a /etc/fstab >/dev/null
  fi
  run_root sysctl -w vm.swappiness=10 >/dev/null || true
  if [ -d /etc/sysctl.d ]; then
    echo 'vm.swappiness=10' | run_root tee /etc/sysctl.d/99-bot-swap.conf >/dev/null || true
  fi
else
  echo " -> Swap já configurado (${CURRENT_SWAP_MB} MB)."
fi

echo "[2/5] Verificando Docker e Docker Compose..."
if ! command -v docker >/dev/null 2>&1; then
  run_root apt-get update -qq
  run_root apt-get install -y -qq curl ca-certificates git
  curl -fsSL https://get.docker.com | run_root sh
fi

if ! run_root docker compose version >/dev/null 2>&1; then
  run_root apt-get update -qq
  run_root apt-get install -y -qq docker-compose-plugin || run_root apt-get install -y -qq docker-compose-v2
fi

run_root systemctl enable docker >/dev/null 2>&1 || true
run_root systemctl start docker >/dev/null 2>&1 || true

CURRENT_USER="${USER:-$(id -un)}"
if [ "$(id -u)" -ne 0 ] && id -nG "${CURRENT_USER}" | grep -vq '\bdocker\b'; then
  run_root usermod -aG docker "${CURRENT_USER}" || true
fi

DOCKER_CMD=(docker)
if ! docker info >/dev/null 2>&1; then
  DOCKER_CMD=(run_root docker)
fi

echo "[3/5] Liberando porta 3000 no firewall interno (Ubuntu/Oracle Cloud)..."
if command -v ufw >/dev/null 2>&1 && run_root ufw status 2>/dev/null | grep -qi "Status: active"; then
  run_root ufw allow 3000/tcp >/dev/null 2>&1 || true
fi

if command -v iptables >/dev/null 2>&1; then
  if run_root iptables -S INPUT 2>/dev/null | grep -qi "REJECT" && ! run_root iptables -C INPUT -p tcp --dport 3000 -j ACCEPT >/dev/null 2>&1; then
    run_root iptables -I INPUT 1 -p tcp --dport 3000 -j ACCEPT || true
    if command -v netfilter-persistent >/dev/null 2>&1; then
      run_root netfilter-persistent save >/dev/null 2>&1 || true
    fi
  fi
fi

echo "[4/5] Construindo e iniciando o container 24h (restart=unless-stopped)..."
"${DOCKER_CMD[@]}" compose up -d --build

echo "[5/5] Aguardando servidor ficar saudável na porta 3000..."
for _ in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

EXTERNAL_IP="$(curl -fsS --max-time 2 -H 'Metadata-Flavor: Google' http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || curl -fsS --max-time 2 -H 'Authorization: Bearer Oracle' http://169.254.169.254/opc/v2/vnics/ 2>/dev/null | grep -oE '"publicIp"[[:space:]]*:[[:space:]]*"[^"]+"' | head -n 1 | cut -d'"' -f4 || curl -fsS --max-time 3 https://api.ipify.org 2>/dev/null || echo 'SEU_IP_PUBLICO')"

HTTPS_URL=""
if [ "${ENABLE_HTTPS}" = "true" ]; then
  echo " -> Iniciando túnel HTTPS grátis (Cloudflare Quick Tunnel)..."
  "${DOCKER_CMD[@]}" rm -f bot-https >/dev/null 2>&1 || true
  "${DOCKER_CMD[@]}" run -d --name bot-https --restart unless-stopped --network host cloudflare/cloudflared:latest tunnel --no-autoupdate --url http://127.0.0.1:3000 >/dev/null
  for _ in $(seq 1 12); do
    HTTPS_URL="$("${DOCKER_CMD[@]}" logs bot-https 2>&1 | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | head -n 1 || true)"
    if [ -n "${HTTPS_URL}" ]; then
      break
    fi
    sleep 2
  done
fi

echo ""
echo "================================================================"
echo " Bot WhatsApp Affiliate Mirror rodando 24h!"
echo " Painel HTTP direto : http://${EXTERNAL_IP}:3000"
if [ -n "${HTTPS_URL}" ]; then
  echo " Painel HTTPS grátis: ${HTTPS_URL}"
elif [ "${ENABLE_HTTPS}" = "true" ]; then
  echo " Painel HTTPS grátis: rode '${DOCKER_CMD[*]} logs bot-https' para ver o link"
fi
echo " Ver logs ao vivo   : ${DOCKER_CMD[*]} compose logs -f"
echo " Atualizar código   : git pull && ${DOCKER_CMD[*]} compose up -d --build"
echo "================================================================"
