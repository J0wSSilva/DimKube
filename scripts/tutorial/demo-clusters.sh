#!/usr/bin/env bash
# Two disposable Kubernetes clusters (k3s in Docker) with made-up workloads, used to take the
# pictures of the tutorial. They only listen on this computer. Run from the repository root.
#   bash scripts/tutorial/demo-clusters.sh          creates them
#   bash scripts/tutorial/demo-clusters.sh down     removes them
# The kubeconfigs are written to $DEMO_DIR (default C:/dimkube-demo) and nowhere else.
set -euo pipefail
export MSYS_NO_PATHCONV=1
DEMO_DIR=${DEMO_DIR:-C:/dimkube-demo}
IMAGE=${K3S_IMAGE:-rancher/k3s:v1.34.1-k3s1}
NAMES=(loja-dev loja-prod)
OFFLINE_IMAGES="rancher/mirrored-pause:3.10.2 rancher/mirrored-coredns-coredns:1.14.7 rancher/mirrored-metrics-server:v0.9.0 rancher/local-path-provisioner:v0.0.37 rancher/mirrored-library-busybox:1.37.0"

if [ "${1:-}" = "down" ]; then
  for name in "${NAMES[@]}"; do docker rm -f "dimkube-demo-$name" >/dev/null 2>&1 || true; done
  echo "clusters removed"
  exit 0
fi

mkdir -p "$DEMO_DIR"
port=6551
for name in "${NAMES[@]}"; do
  box="dimkube-demo-$name"
  docker run -d --name "$box" --privileged --tmpfs /run --tmpfs /var/run \
    -p "127.0.0.1:$port:6443" "$IMAGE" \
    server --node-name "$name-node" --tls-san 127.0.0.1 --disable traefik --disable servicelb >/dev/null
  until docker exec "$box" kubectl get nodes 2>/dev/null | grep -q ' Ready'; do sleep 3; done
  # Images already on this computer go straight into the cluster; the others are pulled as usual.
  local_images=()
  for image in $OFFLINE_IMAGES; do docker image inspect "$image" >/dev/null 2>&1 && local_images+=("$image"); done
  if [ ${#local_images[@]} -gt 0 ]; then
    docker save -o "$DEMO_DIR/images.tar" "${local_images[@]}"
    docker cp "$DEMO_DIR/images.tar" "$box:/images.tar"
    docker exec "$box" ctr -n k8s.io images import /images.tar >/dev/null
    docker exec "$box" ctr -n k8s.io images tag docker.io/rancher/mirrored-library-busybox:1.37.0 \
      docker.io/library/busybox:1.37 >/dev/null 2>&1 || true
    rm -f "$DEMO_DIR/images.tar"
  fi
  docker exec -i "$box" kubectl apply -f - <tests/fixtures/real-cluster/workload.yaml >/dev/null
  docker exec "$box" kubectl wait --for=condition=Established crd --all --timeout=60s >/dev/null
  docker exec -i "$box" kubectl apply -f - <tests/fixtures/real-cluster/instances.yaml >/dev/null
  sed "s/loja-dev-node/$name-node/" scripts/tutorial/demo-extras.yaml |
    docker exec -i "$box" kubectl apply -f - >/dev/null
  # A certificate signing request waiting for approval, for the CSR list.
  # The key of the example request is not needed: it goes to a temporary file that is removed.
  request=$(openssl req -new -newkey rsa:2048 -nodes -keyout "$DEMO_DIR/csr.key" -subj "/CN=pessoa-de-exemplo" 2>/dev/null |
    base64 | tr -d '\r\n')
  rm -f "$DEMO_DIR/csr.key"
  printf 'apiVersion: certificates.k8s.io/v1\nkind: CertificateSigningRequest\nmetadata: { name: pedido-de-exemplo }\nspec:\n  signerName: kubernetes.io/kube-apiserver-client\n  usages: ["client auth"]\n  request: %s\n' "$request" |
    docker exec -i "$box" kubectl apply -f - >/dev/null
  docker exec "$box" cat /etc/rancher/k3s/k3s.yaml |
    sed -e "s/127.0.0.1:6443/127.0.0.1:$port/" -e "s/: default$/: $name/" >"$DEMO_DIR/$name.yaml"
  echo "$name ready: $DEMO_DIR/$name.yaml"
  port=$((port + 1))
done

# A tiny Helm release (a single ConfigMap), so the Helm list has something to show.
if command -v helm >/dev/null; then
  chart="$DEMO_DIR/chart/loja-config"
  mkdir -p "$chart/templates"
  printf 'apiVersion: v2\nname: loja-config\nversion: 0.1.0\n' >"$chart/Chart.yaml"
  printf 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Release.Name }}-config\ndata:\n  tema: claro\n' \
    >"$chart/templates/configmap.yaml"
  for _ in install upgrade; do
    helm upgrade --install vitrine "$chart" -n team-a \
      --kubeconfig "$DEMO_DIR/loja-dev.yaml" --kube-context loja-dev >/dev/null
  done
  echo "helm release ready"
fi
