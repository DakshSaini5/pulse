/**
 * Context-Aware Medical Assertion & Hardened SSRF-Safe Public HTML Fetcher (Stage C2).
 * Security fixes:
 * - True DNS pinning via http/https `lookup` callback (prevents DNS rebinding TOCTOU while keeping TLS SNI & cert verification intact)
 * - Streaming byte limit: destroys socket immediately when response exceeds maxBytes (no full-body arrayBuffer buffering)
 * - IPv4-mapped IPv6 & non-public range blocking (::ffff:127.0.0.1, 169.254.x.x, 10/8, 172.16/12, 192.168/16, 100.64/10, fc00/7, fe80/10)
 * - Rejects embedded URL credentials (user:pass@host) and non-http/https protocols
 * - Enforces single total deadline across DNS, redirects, and streaming body
 * - Validates every redirect hop before connecting
 * - Branch-specific evidence requires branchHint inside the local section/excerpt (not just anywhere on the page)
 */
import net from 'net';
import http from 'http';
import https from 'https';
import dns from 'dns/promises';

export type AssertionRelation =
  | 'OFFERS_DEPARTMENT'
  | 'OFFERS_SERVICE'
  | 'EDUCATIONAL_ARTICLE'
  | 'DISEASE_MENTION'
  | 'DOCTOR_QUALIFICATION'
  | 'TESTIMONIAL'
  | 'GROUP_MARKETING'
  | 'OTHER_BRANCH'
  | 'RELATED_DISTINCT_SUBSPECIALTY'
  | 'TRADITIONAL_SYSTEM_CLAIM'
  | 'UNCERTAIN';

export type MedicalSystem = 'MODERN_ALLOPATHIC' | 'AYUSH' | 'DENTAL' | 'INTEGRATED' | 'UNKNOWN';

export interface StructuredEvidenceAssertion {
  facilityName: string;
  branchHint: string | null;
  specialtyOrService: string;
  relation: AssertionRelation;
  evidenceType: 'OFFICIAL_WEBSITE_DEPT_LIST' | 'NON_DEPT_MENTION' | 'DOMAIN_REJECTED';
  excerpt: string;
  sourceUrl: string;
  retrievedAt: string;
  confidence: 'LOW' | 'MEDIUM';
  uncertainty: string;
  medicalSystem: MedicalSystem;
  acceptedForReviewQueue: boolean;
}

const SPAM_OR_REPURPOSED_RE = /\b(casino|slot\s*gacor|poker|betting|roulette|jackpot|judi\s*online|togel|sportsbook|crypto\s+airdrop|viagra|adult\s+dating|escort)\b/i;
const EDUCATIONAL_CONTEXT_RE = /\b(blog|article|guide|how\s+to|when\s+do|tips\s+for|frequently\s+asked|faq|care\s+tips|baby\s+teeth|milk\s+teeth|home\s+remedies|understanding|what\s+is)\b/i;
const DISEASE_MENTION_RE = /\b(we\s+treat|treatment\s+for|relief\s+from|cure\s+for|causes\s+of|symptoms\s+of|prevention\s+of|home\s+remedy|ayurvedic\s+management)\b/i;
const TESTIMONIAL_CONTEXT_RE = /\b(testimonial|patient\s+story|patient\s+review|feedback|what\s+our\s+patients\s+say|google\s+review)\b/i;
const GROUP_MARKETING_RE = /\b(across\s+(?:our|all)\s+(?:hospitals|centres|centers|branches|network)|group\s+of\s+hospitals|pan[-\s]india\s+network|at\s+select\s+(?:centres|centers|branches))\b/i;
const DEPT_HEADER_RE = /\b(departments?|specialit(?:y|ies)|cent(?:re|er)s?\s+of\s+excellence|clinical\s+services|our\s+services|facilities\s+available)\b/i;
const AYUSH_SITE_RE = /\b(ayurved\w*|panchakarma|dosha|vaidya|homeopath\w*|homoeopath\w*|unani|siddha)\b/i;
const PEDIATRIC_OPHTHAL_RE = /\b(p(?:a)?ediatric\s+ophthalm\w*|p(?:a)?ediatric\s+eye|children'?s\s+eye|squint\s*(?:&|and)\s*p(?:a)?ediatric)\b/i;
const DOCTOR_QUAL_RE = /\b(mbbs|md|ms|dnb|frcs|fellowship|formerly\s+at|trained\s+at|alumni)\b/i;

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast/reserved
  return false;
}

export function isPrivateOrUnsafeHost(hostname: string): boolean {
  const h = (hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;

  if (net.isIPv4(h)) return isPrivateIPv4(h);

  if (net.isIPv6(h)) {
    if (h === '::' || h === '::1') return true;
    // IPv4-mapped IPv6 dotted form: ::ffff:127.0.0.1
    const dotted = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (dotted) return isPrivateIPv4(dotted[1]);
    // IPv4-mapped IPv6 hex form: ::ffff:7f00:1
    const hexMapped = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIPv4(ipv4);
    }
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:') || h.startsWith('ff')) return true;
    if (h.startsWith('64:ff9b:')) return true; // NAT64
    return false;
  }
  return false;
}

export function validateSafePublicUrl(rawUrl?: string | null): {
  safe: boolean;
  normalizedUrl: string | null;
  reason?: string;
} {
  const s = (rawUrl || '').trim();
  if (!s) return { safe: false, normalizedUrl: null, reason: 'EMPTY' };
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { safe: false, normalizedUrl: null, reason: 'INVALID_URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, normalizedUrl: null, reason: 'DISALLOWED_PROTOCOL' };
  }
  if (parsed.username || parsed.password) {
    return { safe: false, normalizedUrl: null, reason: 'DISALLOWED_URL_CREDENTIALS' };
  }
  if (isPrivateOrUnsafeHost(parsed.hostname)) {
    return { safe: false, normalizedUrl: null, reason: 'UNSAFE_PRIVATE_OR_LOOPBACK_HOST' };
  }
  return { safe: true, normalizedUrl: parsed.toString() };
}

export function normalizeIndianPhones(rawPhone?: string | null): string | null {
  const s = (rawPhone || '').trim();
  if (!s) return null;
  const parts = s.split(/[;,/|]+/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const p of parts) {
    const digits = p.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 13) continue;
    const key = digits.slice(-10);
    if (seen.has(key)) continue;
    seen.add(key);
    if (digits.length === 10 && /^[6-9]/.test(digits)) {
      cleaned.push(`+91 ${digits.slice(0, 5)} ${digits.slice(5)}`);
    } else if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2)) && !/^\+?91[\s-]\d{2,3}[\s-]\d{4}/.test(p)) {
      cleaned.push(`+91 ${digits.slice(2, 7)} ${digits.slice(7)}`);
    } else {
      cleaned.push(p);
    }
  }
  return cleaned.length > 0 ? cleaned.join('; ') : null;
}

export function validateWebsiteMatchesFacility(
  facilityName: string,
  pageTitle: string,
  pageBodySample: string,
  domainUrl: string
): { valid: boolean; reason?: string } {
  const combined = `${pageTitle} ${pageBodySample.slice(0, 2000)}`.toLowerCase();
  if (SPAM_OR_REPURPOSED_RE.test(combined)) {
    return { valid: false, reason: 'REPURPOSED_SPAM_OR_GAMING_DOMAIN' };
  }

  const lowerName = (facilityName || '').toLowerCase();
  const lowerDomain = (domainUrl || '').toLowerCase();
  const lowerTitle = (pageTitle || '').toLowerCase();

  const isDiagnostics = /\b(diagnostic\w*|pathology|lab|laboratory)\b/i.test(lowerName);
  const isDentalUnit = /\b(dental|dentist|orthodont)\b/i.test(lowerName);
  if (isDiagnostics && !isDentalUnit && /\b(white\s*dental|dental\s*care|dental\s*clinic|dentistry)\b/i.test(`${lowerDomain} ${lowerTitle}`)) {
    return { valid: false, reason: 'BRAND_UNIT_MISMATCH_DIAGNOSTIC_VS_DENTAL' };
  }
  if (isDentalUnit && !isDiagnostics && /\b(diagnostics|pathology\s*lab)\b/i.test(`${lowerDomain} ${lowerTitle}`)) {
    return { valid: false, reason: 'BRAND_UNIT_MISMATCH_DENTAL_VS_DIAGNOSTIC' };
  }

  const stopWords = new Set(['hospital', 'hospitals', 'clinic', 'clinics', 'centre', 'center', 'care', 'medical', 'health', 'multi', 'super', 'speciality', 'specialty', 'nursing', 'home', 'institute', 'research', 'foundation', 'trust', 'memorial', 'india', 'bangalore', 'bengaluru', 'delhi', 'mumbai', 'chennai', 'hyderabad', 'pune', 'kolkata', 'jaipur']);
  const tokens = lowerName.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 4 && !stopWords.has(t));
  if (tokens.length > 0 && !tokens.some((tok) => combined.includes(tok) || lowerDomain.includes(tok))) {
    return { valid: false, reason: 'POSITIVE_IDENTITY_MISMATCH' };
  }

  return { valid: true };
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  allowTruncate?: boolean;
  /** Test seam ONLY — never allow private IPs unless explicitly enabled by unit tests. */
  _testAllowLoopback?: boolean;
  _testLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

/**
 * DNS-pinned, streaming-bounded SSRF-safe public HTML fetcher.
 * Constrains the actual TCP socket to the validated resolved IP while preserving TLS SNI & hostname verification.
 */
export async function safeFetchPublicHtml(
  rawUrl: string,
  options?: SafeFetchOptions
): Promise<{ ok: boolean; status: number; finalUrl?: string; text: string; truncated?: boolean; error?: string }> {
  const deadline = Date.now() + (options?.timeoutMs ?? 8000);
  const maxBytes = options?.maxBytes ?? 250_000;
  const maxRedirects = options?.maxRedirects ?? 3;
  const isTestEnv = process.env.NODE_ENV === 'test';
  const allowLoopback = isTestEnv && Boolean(options?._testAllowLoopback);
  const lookupFn = (isTestEnv && options?._testLookup) ? options._testLookup : ((host: string) => dns.lookup(host, { all: true }));

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return { ok: false, status: 0, text: '', error: 'TOTAL_DEADLINE_EXCEEDED' };

    const check = allowLoopback
      ? (() => {
          try {
            const p = new URL(currentUrl);
            if (p.protocol !== 'http:' && p.protocol !== 'https:') return { safe: false, normalizedUrl: null, reason: 'DISALLOWED_PROTOCOL' };
            if (p.username || p.password) return { safe: false, normalizedUrl: null, reason: 'DISALLOWED_URL_CREDENTIALS' };
            return { safe: true, normalizedUrl: p.toString() };
          } catch {
            return { safe: false, normalizedUrl: null, reason: 'INVALID_URL' };
          }
        })()
      : validateSafePublicUrl(currentUrl);

    if (!check.safe || !check.normalizedUrl) {
      return { ok: false, status: 0, text: '', error: check.reason || 'UNSAFE_URL' };
    }

    const parsed = new URL(check.normalizedUrl);
    let resolved: Array<{ address: string; family: number }>;
    try {
      const dnsRemaining = Math.max(1, deadline - Date.now());
      resolved = await new Promise<Array<{ address: string; family: number }>>((res, rej) => {
        const dt = setTimeout(() => rej(new Error('TOTAL_DEADLINE_EXCEEDED')), dnsRemaining);
        lookupFn(parsed.hostname).then(
          (v) => { clearTimeout(dt); res(v); },
          (e) => { clearTimeout(dt); rej(e); }
        );
      });
    } catch (e: any) {
      return {
        ok: false,
        status: 0,
        text: '',
        error: e?.message === 'TOTAL_DEADLINE_EXCEEDED' ? 'TOTAL_DEADLINE_EXCEEDED' : 'DNS_LOOKUP_FAILED',
      };
    }
    if (!resolved.length || (!allowLoopback && resolved.some((a) => isPrivateOrUnsafeHost(a.address)))) {
      return { ok: false, status: 0, text: '', error: 'DNS_RESOLVED_TO_PRIVATE_IP' };
    }
    const pinned = resolved[0];

    const hopResult = await new Promise<{
      kind: 'redirect' | 'done' | 'error';
      status: number;
      location?: string;
      text: string;
      truncated?: boolean;
      error?: string;
    }>((resolve) => {
      let settled = false;
      const finish = (v: any) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(v);
        }
      };

      const transport = parsed.protocol === 'https:' ? https : http;
      const req = transport.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || undefined,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          servername: parsed.protocol === 'https:' ? parsed.hostname : undefined, // preserves TLS SNI & cert validation
          headers: {
            Host: parsed.host,
            'User-Agent': 'PulseHealthcareEvalBot/1.0 (read-only research; contact@pulsehealthcare.in)',
            Accept: 'text/html,application/xhtml+xml',
          },
          // Pin socket directly to the pre-validated IP (prevents DNS rebinding TOCTOU!)
          // Supports both single-address and Node 22+ { all: true } lookup signatures.
          lookup: (_host, opts, cb) => {
            if (opts && (opts as any).all) {
              cb(null, [{ address: pinned.address, family: pinned.family }] as any);
            } else {
              cb(null, pinned.address, pinned.family);
            }
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400) {
            res.resume();
            finish({ kind: 'redirect', status, location: res.headers.location, text: '' });
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            finish({ kind: 'done', status, text: '' });
            return;
          }

          let totalBytes = 0;
          let wasTruncated = false;
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => {
            if (totalBytes + chunk.length > maxBytes) {
              if (options?.allowTruncate) {
                wasTruncated = true;
                const remain = Math.max(0, maxBytes - totalBytes);
                if (remain > 0) chunks.push(chunk.subarray(0, remain));
                res.destroy();
                req.destroy();
                finish({ kind: 'done', status, text: Buffer.concat(chunks).toString('utf8'), truncated: true });
                return;
              }
              res.destroy();
              req.destroy();
              finish({ kind: 'error', status, text: '', error: 'RESPONSE_TOO_LARGE' });
              return;
            }
            totalBytes += chunk.length;
            chunks.push(chunk);
          });
          res.on('end', () => {
            finish({ kind: 'done', status, text: Buffer.concat(chunks).toString('utf8'), truncated: wasTruncated });
          });
          res.on('error', () => {
            finish({ kind: 'error', status, text: '', error: 'STREAM_ERROR' });
          });
        }
      );

      const timer = setTimeout(() => {
        req.destroy();
        finish({ kind: 'error', status: 0, text: '', error: 'TOTAL_DEADLINE_EXCEEDED' });
      }, Math.max(1, deadline - Date.now()));

      req.on('error', () => {
        finish({ kind: 'error', status: 0, text: '', error: 'FETCH_ERROR' });
      });
      req.end();
    });

    if (hopResult.kind === 'error') {
      return { ok: false, status: hopResult.status, text: '', error: hopResult.error };
    }
    if (hopResult.kind === 'redirect') {
      if (!hopResult.location) return { ok: false, status: hopResult.status, text: '', error: 'REDIRECT_WITHOUT_LOCATION' };
      try {
        currentUrl = new URL(hopResult.location, check.normalizedUrl).toString();
      } catch {
        return { ok: false, status: hopResult.status, text: '', error: 'INVALID_REDIRECT_URL' };
      }
      continue;
    }
    return {
      ok: hopResult.status >= 200 && hopResult.status < 300,
      status: hopResult.status,
      finalUrl: check.normalizedUrl,
      text: hopResult.text,
      truncated: Boolean((hopResult as any).truncated),
    };
  }
  return { ok: false, status: 0, text: '', error: 'TOO_MANY_REDIRECTS' };
}

export function extractContextAwareAssertions(params: {
  facilityName: string;
  branchHint?: string | null;
  sourceUrl: string;
  pageTitle: string;
  plainText: string;
  retrievedAt?: string;
}): {
  domainValid: boolean;
  rejectionReason?: string;
  medicalSystem: MedicalSystem;
  assertions: StructuredEvidenceAssertion[];
} {
  const { facilityName, branchHint = null, sourceUrl, pageTitle, plainText } = params;
  const retrievedAt = params.retrievedAt || new Date().toISOString();

  const domainCheck = validateWebsiteMatchesFacility(facilityName, pageTitle, plainText, sourceUrl);
  if (!domainCheck.valid) {
    return { domainValid: false, rejectionReason: domainCheck.reason, medicalSystem: 'UNKNOWN', assertions: [] };
  }

  const lowerName = facilityName.toLowerCase();
  const isAyush = AYUSH_SITE_RE.test(`${lowerName} ${pageTitle}`);
  const isEyeSpecialist = /\b(eye|ophthalm|netralaya|vision|retina|lasik)\b/i.test(lowerName);
  const isModernHospitalCue = /\b(allopathic|multispecialit|super\s*-?\s*specialit|mbbs|md\b|icu\b|casualty|trauma|surgery|cardiology|orthopaed)\b/i.test(`${lowerName} ${pageTitle}`);
  const medicalSystem: MedicalSystem = isAyush
    ? 'AYUSH'
    : /\b(dental|dentist|orthodont)\b/i.test(lowerName) && !/\bhospital\b/i.test(lowerName)
      ? 'DENTAL'
      : isModernHospitalCue
        ? 'MODERN_ALLOPATHIC'
        : 'UNKNOWN';

  const candidates: Array<{ specialty: string; re: RegExp; isModernSpecialist?: boolean }> = [
    { specialty: 'Dental', re: /\b(dental|dentist|orthodont\w*|baby\s+teeth|root\s+canal)\b/gi, isModernSpecialist: true },
    { specialty: 'Nephrology', re: /\b(nephrolog\w*|dialysis|kidney\s+disease|chronic\s+kidney)\b/gi, isModernSpecialist: true },
    { specialty: 'Pulmonology', re: /\b(pulmonolog\w*|respiratory\s+medicine|asthma|copd|chest\s+medicine)\b/gi, isModernSpecialist: true },
    { specialty: 'Pediatrics', re: /\b(p(?:a)?ediatric\s+ophthalm\w*|p(?:a)?ediatric\s+eye|p(?:a)?ediatrics?|child\s+care|nicu|picu)\b/gi, isModernSpecialist: true },
    { specialty: 'Eye Care', re: /\b(ophthalm\w*|cataract|lasik|retina|glaucoma|eye\s+care)\b/gi, isModernSpecialist: true },
    { specialty: 'Cardiology', re: /\b(cardiology|cardiac|angioplasty|cath\s+lab)\b/gi, isModernSpecialist: true },
    { specialty: 'Orthopedics', re: /\b(orthopaed\w*|orthoped\w*|joint\s+replacement|spine\s+surgery)\b/gi, isModernSpecialist: true },
    { specialty: 'Gynecology', re: /\b(gynaecol\w*|gynecol\w*|obstetric\w*|maternity)\b/gi, isModernSpecialist: true },
    { specialty: 'Fertility & Reproductive Medicine', re: /\b(ivf|fertility|icsi|iui|reproductive\s+medicine)\b/gi, isModernSpecialist: true },
    { specialty: 'ENT', re: /\b(ent|otolaryng\w*|cochlear)\b/gi, isModernSpecialist: true },
    { specialty: 'Neurology', re: /\b(neurolog\w*|neurosurgery|stroke\s+unit)\b/gi, isModernSpecialist: true },
    { specialty: 'Oncology', re: /\b(oncolog\w*|chemotherapy|radiotherapy|cancer\s+care)\b/gi, isModernSpecialist: true },
    { specialty: 'Urology', re: /\b(urolog\w*|androlog\w*)\b/gi, isModernSpecialist: true },
    { specialty: 'Gastroenterology', re: /\b(gastroenterolog\w*|endoscop\w*|hepatolog\w*)\b/gi, isModernSpecialist: true },
    { specialty: 'Dermatology', re: /\b(dermatolog\w*|cosmetolog\w*|skin\s+clinic)\b/gi, isModernSpecialist: true },
    { specialty: 'Psychiatry', re: /\b(psychiatr\w*|mental\s+health)\b/gi, isModernSpecialist: true },
    { specialty: 'AYUSH', re: /\b(ayurved\w*|panchakarma|homeopath\w*|homoeopath\w*|unani|siddha)\b/gi },
  ];

  const assertions: StructuredEvidenceAssertion[] = [];
  for (const c of candidates) {
    const matches = Array.from(plainText.matchAll(c.re)).slice(0, 5);
    if (matches.length === 0) continue;

    let chosen: StructuredEvidenceAssertion | null = null;
    for (const m of matches) {
      if (m.index === undefined) continue;
      const start = Math.max(0, m.index - 80);
      const end = Math.min(plainText.length, m.index + m[0].length + 100);
      const excerpt = plainText.slice(start, end).trim();

      let relation: AssertionRelation = 'UNCERTAIN';
      let accepted = false;
      let uncertainty = 'Requires independent human review to confirm branch-level department availability.';

      if (TESTIMONIAL_CONTEXT_RE.test(excerpt)) {
        relation = 'TESTIMONIAL';
        uncertainty = 'Mention appears inside a patient testimonial, not a clinical department listing.';
      } else if (EDUCATIONAL_CONTEXT_RE.test(excerpt)) {
        relation = 'EDUCATIONAL_ARTICLE';
        uncertainty = 'Mention appears inside an educational/blog article (e.g., baby teeth guide), not a service listing.';
      } else if (GROUP_MARKETING_RE.test(excerpt)) {
        relation = 'GROUP_MARKETING';
        uncertainty = 'Mention appears to describe a hospital group/network rather than confirming this specific branch.';
      } else if (c.specialty === 'Pediatrics' && isEyeSpecialist && PEDIATRIC_OPHTHAL_RE.test(excerpt)) {
        relation = 'RELATED_DISTINCT_SUBSPECIALTY';
        uncertainty = 'Pediatric ophthalmology is an eye subspecialty, not evidence of a general Pediatrics department.';
      } else if (isAyush && c.isModernSpecialist && c.specialty !== 'AYUSH') {
        relation = DISEASE_MENTION_RE.test(excerpt) ? 'DISEASE_MENTION' : 'TRADITIONAL_SYSTEM_CLAIM';
        uncertainty = 'AYUSH/Ayurveda website mentioning a condition does not confirm a modern allopathic specialist department.';
      } else if (DISEASE_MENTION_RE.test(excerpt)) {
        relation = 'DISEASE_MENTION';
        uncertainty = 'Condition/treatment mention without confirmed department listing.';
      } else if (DOCTOR_QUAL_RE.test(excerpt) && !DEPT_HEADER_RE.test(excerpt)) {
        relation = 'DOCTOR_QUALIFICATION';
        uncertainty = 'Doctor qualification/history mention alone does not establish an active department.';
      } else if (DEPT_HEADER_RE.test(excerpt)) {
        relation = 'OFFERS_DEPARTMENT';
        // Branch association must be supported in the local excerpt OR page title (not merely mentioned elsewhere in footer/nav)
        if (branchHint && !`${pageTitle} ${excerpt}`.toLowerCase().includes(branchHint.toLowerCase())) {
          relation = 'OTHER_BRANCH';
          accepted = false;
          uncertainty = `Branch hint "${branchHint}" not confirmed inside the department section or page title.`;
        } else {
          accepted = true;
          uncertainty = 'Proposed from department/service heading; still requires human branch-level verification.';
        }
      } else {
        relation = 'UNCERTAIN';
        uncertainty = 'Insufficient structural context to classify as a department.';
      }

      const candidateAssertion: StructuredEvidenceAssertion = {
        facilityName,
        branchHint,
        specialtyOrService: c.specialty,
        relation,
        evidenceType: accepted ? 'OFFICIAL_WEBSITE_DEPT_LIST' : 'NON_DEPT_MENTION',
        excerpt,
        sourceUrl,
        retrievedAt,
        confidence: accepted ? 'MEDIUM' : 'LOW',
        uncertainty,
        medicalSystem,
        acceptedForReviewQueue: accepted,
      };
      if (!chosen || (candidateAssertion.acceptedForReviewQueue && !chosen.acceptedForReviewQueue)) {
        chosen = candidateAssertion;
      }
      if (chosen.acceptedForReviewQueue) break;
    }

    if (chosen) assertions.push(chosen);
  }

  return { domainValid: true, medicalSystem, assertions };
}
