# Image used by nektos/act for the ubuntu-24.04 jobs.
# The GitHub-hosted ubuntu-24.04 runner ships rustup and cargo; the catthehacker act image does not.
# Nothing else is added: the workflows still install their own dependencies.
FROM catthehacker/ubuntu:act-24.04
ARG RUST_CHANNEL
LABEL dimkube.rust-channel="${RUST_CHANNEL}"
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain "${RUST_CHANNEL}" -c rustfmt -c clippy \
 && for f in /root/.cargo/bin/*; do ln -sf "$f" "/usr/local/bin/$(basename "$f")"; done
