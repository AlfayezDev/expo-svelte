# syntax=docker/dockerfile:1
FROM node:25.0.0-bookworm AS workspace
WORKDIR /workspace/expo-svelte-ci
RUN npm install -g pnpm@12.3.4
COPY . .
RUN --mount=type=cache,id=expo-svelte-pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

FROM workspace AS docs-build
ENV SITE_URL=https://expo-svelte.alfayez.dev
RUN pnpm --dir apps/docs build

FROM nginx:1.31.9-alpine AS docs
COPY --from=docs-build /workspace/expo-svelte-ci/apps/docs/build /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

FROM workspace AS ci
RUN apt-get update && apt-get install -y --no-install-recommends \
      openjdk-17-jdk-headless g++ clang libclang-rt-14-dev unzip curl ca-certificates git rsync && \
    rm -rf /var/lib/apt/lists/* && \
    git config --global --add safe.directory '*'
ENV BUN_INSTALL=/opt/bun
ENV PATH="/opt/bun/bin:${PATH}"
RUN curl -fsSL https://bun.sh/install | bash -s "bun-v1.3.14"
ENV ANDROID_HOME=/opt/android-sdk
RUN mkdir -p /opt/android-sdk/platforms/android-36 && \
    curl -fsSL https://dl.google.com/android/repository/platform-36_r02.zip -o /tmp/platform-36.zip && \
    unzip -p /tmp/platform-36.zip 'android-36/android.jar' > /opt/android-sdk/platforms/android-36/android.jar && \
    test -s /opt/android-sdk/platforms/android-36/android.jar && \
    rm -f /tmp/platform-36.zip
RUN bash apps/qa/qa/ci/host-tools.sh /opt/host-tools
COPY deploy/scripts/run-ci.sh /usr/local/bin/run-ci.sh
RUN chmod +x /usr/local/bin/run-ci.sh
CMD ["/usr/local/bin/run-ci.sh"]

FROM workspace AS release
COPY deploy/scripts/run-release.sh /usr/local/bin/run-release.sh
RUN chmod +x /usr/local/bin/run-release.sh
CMD ["/usr/local/bin/run-release.sh"]
