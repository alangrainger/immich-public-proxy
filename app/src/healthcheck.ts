// Container healthcheck: `node dist/healthcheck.js` (see shared/src/healthcheck.ts)
import { probeHealth } from '@ipp/core/dist/healthcheck'

probeHealth('/share/healthcheck')
