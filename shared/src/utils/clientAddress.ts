import { isIPv4, isIPv6 } from 'net'

/**
 * The address a per-visitor limit counts against. IPv4 addresses (including
 * IPv4-mapped IPv6, `::ffff:1.2.3.4`) are used as they are. An IPv6 address
 * is cut to its /64, because one visitor is normally given a whole /64 and
 * can pick a fresh address inside it for every request.
 *
 * Anything unparseable (or a missing address) is returned unchanged, or as
 * `unknown`, so it still lands in a bucket of its own.
 */
export function addressBucket (ip: string | undefined): string {
  if (!ip) return 'unknown'
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  if (mapped && isIPv4(mapped[1])) return mapped[1]
  if (!isIPv6(ip)) return ip
  const hextets = expandIPv6(ip)
  return hextets ? hextets.slice(0, 4).join(':') + '::/64' : ip
}

/** The eight hextets of an IPv6 address, lower case without leading zeros, or undefined. */
function expandIPv6 (ip: string): string[] | undefined {
  // Drop a zone id (`fe80::1%eth0`) and turn an embedded IPv4 tail into two hextets
  let address = ip.split('%')[0].toLowerCase()
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address)
  if (v4) {
    const [a, b, c, d] = v4[1].split('.').map(Number)
    address = address.slice(0, -v4[1].length) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16)
  }
  const halves = address.split('::')
  if (halves.length > 2) return undefined
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0) return undefined
  const all = [...head, ...Array(fill).fill('0'), ...tail]
  if (all.length !== 8) return undefined
  return all.map(h => parseInt(h, 16).toString(16))
}
