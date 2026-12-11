#!/usr/bin/env bash
set -euo pipefail
tools_dir="$RUNNER_TEMP/dimkube-security"
mkdir -p "$tools_dir"
curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
  https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz -o "$tools_dir/gitleaks.tgz"
curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
  https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz -o "$tools_dir/actionlint.tgz"
echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  $tools_dir/gitleaks.tgz" | sha256sum --check --strict
echo "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8  $tools_dir/actionlint.tgz" | sha256sum --check --strict
tar -xzf "$tools_dir/gitleaks.tgz" -C "$tools_dir" gitleaks
tar -xzf "$tools_dir/actionlint.tgz" -C "$tools_dir" actionlint
python3 -m venv "$tools_dir/python"
"$tools_dir/python/bin/python" -m pip install --disable-pip-version-check 'semgrep==1.182.1' 'zizmor==1.31.1'
echo "$tools_dir" >> "$GITHUB_PATH"
echo "$tools_dir/python/bin" >> "$GITHUB_PATH"
