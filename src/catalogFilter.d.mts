import type { Freelancer } from './types';

export function filterCatalog(
  freelancers: Freelancer[],
  options?: { search?: string; location?: string; status?: string; sort?: string }
): Freelancer[];
