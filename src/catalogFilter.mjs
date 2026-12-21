export function filterCatalog(freelancers, { search = '', location = '', status = '', sort = 'name' } = {}) {
  const query = String(search).trim().toLowerCase();
  const filtered = (Array.isArray(freelancers) ? freelancers : []).filter((talent) => {
    const haystack = [talent.name, talent.service, talent.location, talent.description]
      .map((value) => String(value || '').toLowerCase())
      .join(' ');
    return !talent.archived_at && (!query || haystack.includes(query)) &&
      (!location || talent.location === location) &&
      (!status || talent.status === status);
  });

  return filtered.sort((a, b) => {
    if (sort === 'newest') {
      return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
    }
    return String(a.name || '').localeCompare(String(b.name || ''), 'id');
  });
}
