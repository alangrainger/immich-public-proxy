# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub instead: go to the [Security tab](https://github.com/alangrainger/immich-public-proxy/security) and click **Report a vulnerability**. Only the maintainer can see the report.

Please include the version you tested, the steps to reproduce, and what an attacker could gain.

## Supported versions

Only the latest release gets security fixes. This covers both the `immich-public-proxy` and `immich-public-proxy-upload` images.

## Scope

Immich Public Proxy is meant to expose only what is explicitly shared in Immich. Anything that lets a visitor see or change more than that is in scope, for example:

- reaching assets, albums or metadata that are not part of a share
- getting past a share's password or expiry
- reaching the Immich API or server through the proxy
- uploading through the upload service outside what a share allows

Problems in Immich itself should go to the [Immich project](https://github.com/immich-app/immich/security).
