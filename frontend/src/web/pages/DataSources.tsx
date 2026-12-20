import React, { useEffect } from 'react';
import { Database, Download, ExternalLink, ShieldCheck } from 'lucide-react';
import { api } from '@core/services/api';

export const DataSources: React.FC = () => {
  useEffect(() => {
    document.title = 'Data Sources & Open Data License | Pulse';
  }, []);

  const baseUrl = (api.defaults.baseURL || '').replace(/\/$/, '');
  const downloadUrl = `${baseUrl}/api/hospitals/data-sources/download`;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10 space-y-6">
      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#1A3BAA] bg-[#EEF2FC] px-3 py-1 rounded-full">
          <Database className="w-3.5 h-3.5" />
          Open Data &amp; Licensing
        </div>
        <h1 className="text-3xl font-bold text-[#121414] dark:text-white">Data Sources &amp; ODbL Attribution</h1>
        <p className="text-sm text-[#4B5563] dark:text-slate-300">
          Pulse Healthcare uses geographic healthcare facility records derived from OpenStreetMap
          (<span className="font-medium">© OpenStreetMap contributors</span>) under the{' '}
          <a
            href="https://opendatacommons.org/licenses/odbl/1-0/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#1A3BAA] underline inline-flex items-center gap-1"
          >
            Open Database License (ODbL) 1.0 <ExternalLink className="w-3 h-3" />
          </a>.
        </p>
      </div>

      <div className="rounded-xl border border-[#E5E7EB] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <h2 className="text-base font-semibold text-[#121414] dark:text-white">Derived Public Facility Dataset (v1)</h2>
        <p className="text-sm text-[#4B5563] dark:text-slate-300">
          In accordance with ODbL 1.0 derived-database access obligations, you can download the public OSM-derived
          healthcare facility layer as NDJSON (`pulse-osm-derived-facilities-v1.jsonl`).
        </p>
        <p className="text-xs text-[#6B7280] dark:text-slate-400">
          <strong>Included public fields:</strong> <code>externalSourceId</code>, <code>osmType</code>, <code>name</code>,{' '}
          <code>address</code>, <code>latitude</code>, <code>longitude</code>, <code>facilityType</code>,{' '}
          <code>source</code>, <code>sourceLicense</code>, <code>observedAt</code>.
        </p>
        <a
          href={downloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1A3BAA] hover:bg-[#152E8A] text-white text-sm font-semibold transition-colors"
        >
          <Download className="w-4 h-4" />
          Download OSM-Derived Dataset (JSONL)
        </a>
      </div>

      <div className="rounded-xl border border-[#E5E7EB] dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-5 space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#121414] dark:text-white">
          <ShieldCheck className="w-4 h-4 text-emerald-600" />
          Privacy &amp; Clinical Verification Notice
        </div>
        <p className="text-xs text-[#4B5563] dark:text-slate-300 leading-relaxed">
          User accounts, saved hospitals, reviews, prescriptions, medical reports, credentials, and private
          communications are strictly excluded from all ODbL-derived exports. Ratings come solely from genuine
          Pulse user reviews, and OpenStreetMap emergency tags are treated as source-reported only — never as
          independently verified 24×7 emergency departments.
        </p>
      </div>
    </div>
  );
};

export default DataSources;
