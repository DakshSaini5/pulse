import http from 'http';
import {
  extractContextAwareAssertions,
  isPrivateOrUnsafeHost,
  normalizeIndianPhones,
  safeFetchPublicHtml,
  validateSafePublicUrl,
  validateWebsiteMatchesFacility,
} from '../src/services/c2EvidenceExtractor';
import { isGenericPlaceholderAddress } from '../src/services/hospitalIntegrity';

describe('C2 Context-Aware Evidence Extractor Regression Tests', () => {
  it('rejects baby-teeth educational article on Apollo Cradle Jayanagar (not Dental department)', () => {
    const res = extractContextAwareAssertions({
      facilityName: 'Apollo Cradle Jayanagar',
      branchHint: 'Jayanagar',
      sourceUrl: 'https://apollocradle.com/blog/baby-teeth-guide',
      pageTitle: 'Apollo Cradle - Baby Teeth Guide',
      plainText: 'Blog article: Tips for parents on when baby teeth appear and care tips for infants.',
    });
    const dental = res.assertions.find((a) => a.specialtyOrService === 'Dental');
    expect(dental).toBeDefined();
    expect(dental!.relation).toBe('EDUCATIONAL_ARTICLE');
    expect(dental!.acceptedForReviewQueue).toBe(false);
  });

  it('rejects disease mentions on Pracheta Ayurvedic Clinic (not modern Nephrology/Pulmonology)', () => {
    const res = extractContextAwareAssertions({
      facilityName: 'Pracheta Ayurvedic Clinic',
      sourceUrl: 'https://prachetaayurveda.example.com/',
      pageTitle: 'Pracheta Ayurvedic Clinic - Classical Ayurveda',
      plainText: 'Ayurvedic management and treatment for chronic kidney disease and asthma relief from dosha imbalance.',
    });
    expect(res.medicalSystem).toBe('AYUSH');
    for (const spec of ['Nephrology', 'Pulmonology']) {
      const a = res.assertions.find((x) => x.specialtyOrService === spec);
      expect(a).toBeDefined();
      expect(['DISEASE_MENTION', 'TRADITIONAL_SYSTEM_CLAIM']).toContain(a!.relation);
      expect(a!.acceptedForReviewQueue).toBe(false);
    }
  });

  it('does not infer general Pediatrics from pediatric ophthalmology on Zamindar Eye Centre', () => {
    const res = extractContextAwareAssertions({
      facilityName: 'Zamindar Eye Centre',
      sourceUrl: 'https://zamindareye.example.com/',
      pageTitle: 'Zamindar Eye Centre',
      plainText: 'Our services include cataract surgery and pediatric ophthalmology for squint care.',
    });
    const peds = res.assertions.find((a) => a.specialtyOrService === 'Pediatrics');
    expect(peds).toBeDefined();
    expect(peds!.relation).toBe('RELATED_DISTINCT_SUBSPECIALTY');
    expect(peds!.acceptedForReviewQueue).toBe(false);
  });

  it('flags group-wide marketing rather than assigning to Kinder Womens Hospital branch', () => {
    const res = extractContextAwareAssertions({
      facilityName: "Kinder Women's Hospital",
      branchHint: 'Whitefield',
      sourceUrl: 'https://kinder.example.com/',
      pageTitle: 'Kinder Group of Hospitals',
      plainText: 'Across all our hospitals and pan-India network we offer Cardiology and Neurology at select branches.',
    });
    const card = res.assertions.find((a) => a.specialtyOrService === 'Cardiology');
    expect(card).toBeDefined();
    expect(card!.relation).toBe('GROUP_MARKETING');
    expect(card!.acceptedForReviewQueue).toBe(false);
  });

  it('rejects Apollo Diagnostics linked to Apollo White Dental website', () => {
    const check = validateWebsiteMatchesFacility(
      'Apollo Diagnostics',
      'Apollo White Dental Care Clinic',
      'Comprehensive dentistry and dental implants',
      'https://apollowhitedental.in/'
    );
    expect(check.valid).toBe(false);
    expect(check.reason).toBe('BRAND_UNIT_MISMATCH_DIAGNOSTIC_VS_DENTAL');
  });

  it('rejects repurposed gaming/gambling domain on New Life Hospital Bangalore', () => {
    const check = validateWebsiteMatchesFacility(
      'New Life Hospital Bangalore',
      'Slot Gacor Online Casino Jackpot',
      'Play poker and betting roulette now with online bonus',
      'https://newlifehospital.example.com/'
    );
    expect(check.valid).toBe(false);
    expect(check.reason).toBe('REPURPOSED_SPAM_OR_GAMING_DOMAIN');
  });

  it('accepts explicit department heading on valid official hospital site (still marked MEDIUM / human review)', () => {
    const res = extractContextAwareAssertions({
      facilityName: 'Accord Multi Speciality Hospital',
      branchHint: 'Bhuj',
      sourceUrl: 'https://www.accordhospital.com/',
      pageTitle: 'Accord Multispeciality Hospital Bhuj',
      plainText: 'Departments: Cardiology, Orthopedics, and Neurology services available.',
    });
    expect(res.domainValid).toBe(true);
    const card = res.assertions.find((a) => a.specialtyOrService === 'Cardiology');
    expect(card?.relation).toBe('OFFERS_DEPARTMENT');
    expect(card?.acceptedForReviewQueue).toBe(true);
    expect(card?.confidence).toBe('MEDIUM');
  });

  it('blocks SSRF / private / loopback / metadata / IPv4-mapped IPv6 / credentials URLs', () => {
    expect(isPrivateOrUnsafeHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrUnsafeHost('169.254.169.254')).toBe(true);
    expect(isPrivateOrUnsafeHost('10.0.0.5')).toBe(true);
    expect(isPrivateOrUnsafeHost('localhost')).toBe(true);
    expect(isPrivateOrUnsafeHost('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrUnsafeHost('::ffff:169.254.169.254')).toBe(true);
    expect(isPrivateOrUnsafeHost('::ffff:7f00:1')).toBe(true);
    expect(isPrivateOrUnsafeHost('::1')).toBe(true);
    expect(validateSafePublicUrl('javascript:alert(1)').safe).toBe(false);
    expect(validateSafePublicUrl('https://admin:secret@example.com/').safe).toBe(false);
    expect(validateSafePublicUrl('http://127.0.0.1:5050/api/auth').safe).toBe(false);
    expect(validateSafePublicUrl('https://www.accordhospital.com/').safe).toBe(true);
  });

  it('normalizes semicolon-separated Indian phone numbers cleanly without duplicates', () => {
    expect(normalizeIndianPhones('+91 80 4852 2054;+91 96636 56262')).toBe('+91 80 4852 2054; +91 96636 56262');
    expect(normalizeIndianPhones('9952440457; +91 99524 40457')).toBe('+91 99524 40457');
    expect(normalizeIndianPhones('123')).toBeNull();
  });

  it('protects non-generic existing addresses (explicit verified-field protection fixture)', () => {
    expect(isGenericPlaceholderAddress('395, Sarojini Naidu Road, 641044')).toBe(false);
    expect(isGenericPlaceholderAddress('South India Area')).toBe(true);
    expect(isGenericPlaceholderAddress('North India Area')).toBe(true);
  });

  it('rejects unrelated website failing positive facility identity check', () => {
    const check = validateWebsiteMatchesFacility(
      'Sri Vigneshwara Specialty Hospital',
      'Best Pizza Delivery in Town',
      'Order fresh margherita pizza and pasta online now',
      'https://pizzapalace.example.com/'
    );
    expect(check.valid).toBe(false);
    expect(check.reason).toBe('POSITIVE_IDENTITY_MISMATCH');
  });

  it('inspects multiple occurrences and picks department heading over earlier educational mention', () => {
    const res = extractContextAwareAssertions({
      facilityName: 'Accord Multi Speciality Hospital',
      branchHint: 'Bhuj',
      sourceUrl: 'https://www.accordhospital.com/',
      pageTitle: 'Accord Multispeciality Hospital Bhuj',
      plainText: 'Blog article on Cardiology tips for healthy living. '.padEnd(180, ' ') + 'Departments: Cardiology, Orthopedics available at Bhuj branch.',
    });
    const card = res.assertions.find((a) => a.specialtyOrService === 'Cardiology');
    expect(card?.relation).toBe('OFFERS_DEPARTMENT');
    expect(card?.acceptedForReviewQueue).toBe(true);
  });

  it('keeps medicalSystem UNKNOWN when no clear system cues exist and flags unconfirmed branchHint', () => {
    const res = extractContextAwareAssertions({
      facilityName: 'Shanti Wellness Centre',
      branchHint: 'Indiranagar',
      sourceUrl: 'https://shantiwellness.example.com/',
      pageTitle: 'Shanti Wellness Centre',
      plainText: 'Departments: Orthopedics and Physiotherapy services available in Koramangala.',
    });
    expect(res.medicalSystem).toBe('UNKNOWN');
    const ortho = res.assertions.find((a) => a.specialtyOrService === 'Orthopedics');
    expect(ortho?.relation).toBe('OTHER_BRANCH');
    expect(ortho?.acceptedForReviewQueue).toBe(false);
  });

  it('does not confirm department when branchHint appears only far away in page footer', () => {
    const res = extractContextAwareAssertions({
      facilityName: 'Apollo Multispeciality Hospital',
      branchHint: 'Indiranagar',
      sourceUrl: 'https://apollohospitals.example.com/',
      pageTitle: 'Apollo Hospitals Network',
      plainText: 'Departments: Cardiology and Neurology available. '.padEnd(350, 'x ') + 'Footer links: Indiranagar branch contact.',
    });
    const card = res.assertions.find((a) => a.specialtyOrService === 'Cardiology');
    expect(card?.relation).toBe('OTHER_BRANCH');
    expect(card?.acceptedForReviewQueue).toBe(false);
  });
});

describe('safeFetchPublicHtml network integration tests', () => {
  it('aborts streaming oversized response before buffering whole body', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('A'.repeat(20_000));
      res.end('B'.repeat(20_000));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as any).port;
    try {
      const res = await safeFetchPublicHtml(`http://127.0.0.1:${port}/big`, {
        maxBytes: 1024,
        timeoutMs: 3000,
        _testAllowLoopback: true,
        _testLookup: async () => [{ address: '127.0.0.1', family: 4 }],
      });
      expect(res.ok).toBe(false);
      expect(res.error).toBe('RESPONSE_TOO_LARGE');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('blocks redirect destination resolving to private IP after reaching redirecting server', async () => {
    let hitCount = 0;
    const srv = http.createServer((_req, res) => {
      hitCount += 1;
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as any).port;
    try {
      const res = await safeFetchPublicHtml(`http://public-redir.example:${port}/redir`, {
        timeoutMs: 3000,
        _testAllowLoopback: true,
        _testLookup: async (host: string) =>
          host === 'public-redir.example'
            ? [{ address: '127.0.0.1', family: 4 }]
            : [{ address: '169.254.169.254', family: 4 }],
      });
      expect(hitCount).toBe(1);
      expect(res.ok).toBe(false);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('fetches valid response via DNS-pinned lookup and enforces total timeout', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/slow') {
        setTimeout(() => {
          res.writeHead(200);
          res.end('late');
        }, 500);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<title>Ok</title><p>Hello</p>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as any).port;
    try {
      const ok = await safeFetchPublicHtml(`http://127.0.0.1:${port}/ok`, {
        maxBytes: 4096,
        timeoutMs: 3000,
        _testAllowLoopback: true,
        _testLookup: async () => [{ address: '127.0.0.1', family: 4 }],
      });
      expect(ok.ok).toBe(true);
      expect(ok.text).toContain('Hello');

      const slow = await safeFetchPublicHtml(`http://127.0.0.1:${port}/slow`, {
        timeoutMs: 120,
        _testAllowLoopback: true,
        _testLookup: async () => [{ address: '127.0.0.1', family: 4 }],
      });
      expect(slow.ok).toBe(false);
      expect(slow.error).toBe('TOTAL_DEADLINE_EXCEEDED');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('invokes DNS lookup once per hop using real hostname and pins socket to validated IP', async () => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<title>Pinned:${req.headers.host}</title>`);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as any).port;
    const lookedUpHosts: string[] = [];
    try {
      const res = await safeFetchPublicHtml(`http://rebind-check.example:${port}/pin`, {
        timeoutMs: 3000,
        _testAllowLoopback: true,
        _testLookup: async (host: string) => {
          lookedUpHosts.push(host);
          return lookedUpHosts.length === 1
            ? [{ address: '127.0.0.1', family: 4 }]
            : [{ address: '169.254.169.254', family: 4 }];
        },
      });
      expect(res.ok).toBe(true);
      expect(res.text).toContain(`Pinned:rebind-check.example:${port}`);
      expect(lookedUpHosts).toEqual(['rebind-check.example']);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
