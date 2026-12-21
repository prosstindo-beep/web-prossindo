import React, { useState, useMemo } from 'react';
import { Freelancer } from '../types';
import talentPlaceholder from '../assets/talent-placeholder.svg';
import { filterCatalog } from '../catalogFilter.mjs';
import { 
  Search, 
  MapPin, 
  Tag, 
  Eye, 
  Users, 
  Filter,
  CheckCircle2,
  XCircle
} from 'lucide-react';

interface CatalogViewProps {
  freelancers: Freelancer[];
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  onSelectTalent: (talent: Freelancer) => void;
  onContactWa: (talent: Freelancer) => void;
}

export const CatalogView: React.FC<CatalogViewProps> = ({
  freelancers,
  loading,
  error,
  onRetry,
  onSelectTalent,
  onContactWa
}) => {
  const [search, setSearch] = useState('');
  const [selectedLocation, setSelectedLocation] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');
  const [sort, setSort] = useState('name');

  // Extract unique locations
  const locations = useMemo(() => {
    const set = new Set<string>();
    freelancers.forEach((f) => {
      if (f.location && f.location.trim() && f.location !== '-') {
        set.add(f.location.trim());
      }
    });
    return Array.from(set).sort();
  }, [freelancers]);

  const filtered = useMemo(
    () => filterCatalog(freelancers, { search, location: selectedLocation, status: selectedStatus, sort }),
    [freelancers, search, selectedLocation, selectedStatus, sort]
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
      <div className="mb-6 max-w-2xl">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
          Katalog Talent
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Pilih talent untuk melihat profil dan menghubungi admin.
        </p>
      </div>

      {/* Filter and Search Bar */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="flex-1 flex flex-col sm:flex-row gap-3">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nama, layanan, lokasi, atau deskripsi"
                aria-label="Cari nama, layanan, lokasi, atau deskripsi talent"
                className="min-h-11 w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none text-xs sm:text-sm font-medium transition-all"
              />
            </div>

            {/* Location Select */}
            <div className="relative w-full min-w-0 sm:w-56 sm:shrink-0">
              <MapPin className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
              <select
                value={selectedLocation}
                onChange={(e) => setSelectedLocation(e.target.value)}
                aria-label="Filter lokasi"
                className="min-h-11 w-full pl-10 pr-8 py-2.5 rounded-xl border border-slate-200 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none text-xs sm:text-sm font-medium bg-white transition-all appearance-none cursor-pointer"
              >
                <option value="">Semua Lokasi</option>
                {locations.map((loc) => (
                  <option key={loc} value={loc}>{loc}</option>
                ))}
              </select>
              <Filter className="absolute right-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
            </div>
          </div>

          <select value={selectedStatus} onChange={(e) => setSelectedStatus(e.target.value)} aria-label="Filter status" className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium outline-none focus:border-blue-600 sm:w-40">
            <option value="">Semua Status</option>
            <option value="Available">Tersedia</option>
            <option value="Busy">Penuh</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Urutan katalog" className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium outline-none focus:border-blue-600 sm:w-40">
            <option value="name">Nama A-Z</option>
            <option value="newest">Terbaru</option>
          </select>

          {/* Results Badge */}
          <div className="text-right sm:text-left self-end sm:self-center">
            <span className="text-sm font-semibold text-slate-600">
              {filtered.length} talent
            </span>
          </div>
        </div>
      </div>

      {/* Content Grid */}
      {error && !loading ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-red-200 bg-red-50 p-6 text-center sm:p-10" role="alert">
          <h3 className="text-base font-bold text-red-900">Katalog gagal dimuat</h3>
          <p className="mt-2 text-sm text-red-800">{error}</p>
          <button type="button" onClick={onRetry} className="mt-5 min-h-11 rounded-lg bg-red-700 px-5 text-sm font-semibold text-white hover:bg-red-800">Coba lagi</button>
        </div>
      ) : loading ? (
        <div className="py-20 text-center">
          <div className="w-10 h-10 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
          <p className="text-xs font-semibold text-slate-500">Memuat katalog talenta...</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-6 text-center sm:p-10">
          <div className="w-16 h-16 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-4">
            <Users className="w-8 h-8" />
          </div>
          <h3 className="font-extrabold text-slate-800 text-base mb-1">
            Belum ada talent yang sesuai
          </h3>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            {search || selectedLocation || selectedStatus
              ? 'Tidak ada hasil untuk pencarian dan filter ini. Coba kata kunci atau filter lain.'
              : 'Admin dapat menambahkan talent melalui dashboard.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {filtered.map((talent) => {
            let imgList: string[] = [];
            if (Array.isArray(talent.images)) {
              imgList = talent.images;
            } else if (typeof talent.images === 'string') {
              try {
                imgList = JSON.parse(talent.images);
              } catch (e) {
                imgList = talent.images ? [talent.images] : [];
              }
            }

            const thumbnail = (imgList && imgList.length > 0 && imgList[0])
              ? imgList[0]
              : talentPlaceholder;

            const isAvailable = talent.status === 'Available';

            return (
              <article
                key={talent.id}
                onClick={() => onSelectTalent(talent)}
                className="group flex cursor-pointer flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white transition-shadow hover:shadow-md"
              >
                <div>
                  {/* Thumbnail & Status Badge */}
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
                    <img
                      src={thumbnail}
                      alt={talent.name || 'Talenta'}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).src =
                          talentPlaceholder;
                      }}
                      className="w-full h-full object-cover object-[center_30%]"
                    />
                    <div className="absolute top-3.5 left-3.5">
                      <span
                        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold text-white shadow-md backdrop-blur-sm ${
                          isAvailable ? 'bg-emerald-600/90' : 'bg-red-600/90'
                        }`}
                      >
                        {isAvailable ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5" />
                        )}
                        {isAvailable ? 'Tersedia' : 'Penuh'}
                      </span>
                    </div>

                    {imgList.length > 1 && (
                      <span className="absolute bottom-3 right-3 px-2 py-0.5 rounded-lg bg-black/60 text-white text-[10px] font-bold backdrop-blur-xs">
                        +{imgList.length} Foto
                      </span>
                    )}
                  </div>

                  {/* Body Content */}
                  <div className="p-5 pb-3">
                    <h3 className="mb-2 text-lg font-extrabold tracking-tight text-slate-900">
                      <button type="button" onClick={(e) => { e.stopPropagation(); onSelectTalent(talent); }} className="rounded text-left hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
                        {talent.name || 'Tanpa Nama'}
                      </button>
                    </h3>

                    <div className="flex items-center gap-1.5 text-blue-700 text-xs font-bold mb-2">
                      <Tag className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                      <span className="line-clamp-2">{talent.service || 'Jasa Umum'}</span>
                    </div>

                    <div className="flex items-center gap-1.5 text-slate-500 text-xs">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="line-clamp-2">{talent.location || 'Indonesia'}</span>
                    </div>
                  </div>
                </div>

                {/* Card Footer Actions */}
                <div className="p-5 pt-0">
                  <div className="pt-3.5 border-t border-slate-100 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectTalent(talent);
                      }}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50"
                    >
                      <Eye className="w-4 h-4" />
                      <span>Lihat Profil</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
