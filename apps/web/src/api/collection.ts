/* Data collection templates: the workbook each business object is collected
 * in. Types mirror the `Collection*` models in
 * apps/api/charlie/schemas/core.py. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, withBase } from './client';

/** The file itself. No count of anything inside it: the server never parses
 *  it, so the size is all it can honestly say. */
export interface CollectionTemplate {
  fileName: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
}

/** One business object on the page: what its workbook has to cover, and the
 *  workbook if it has one. */
export interface CollectionObject {
  id: number;
  name: string;
  componentCount: number;
  template: CollectionTemplate | null;
}

export interface CollectionModule {
  id: number;
  name: string;
  businessObjects: CollectionObject[];
}

export const keys = { collection: ['collection-templates'] as const };

export const useCollectionTemplates = (enabled = true) =>
  useQuery({
    queryKey: keys.collection,
    queryFn: () => api<CollectionModule[]>('/api/collection-templates'),
    enabled,
  });

/** Where the browser fetches the file from. A plain link, not `api()`: a
 *  download is the browser's own job, and a GET carries no CSRF token. */
export const collectionTemplateUrl = (businessObjectId: number): string =>
  withBase(`/api/collection-templates/${businessObjectId}/file`);

export function useCollectionTemplateActions() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: [...keys.collection] });
  return {
    upload: useMutation({
      mutationFn: ({ businessObjectId, file }: { businessObjectId: number; file: File }) => {
        const body = new FormData();
        body.append('file', file);
        return api<CollectionObject>(`/api/collection-templates/${businessObjectId}`, { method: 'PUT', body });
      },
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (businessObjectId: number) =>
        api<CollectionObject>(`/api/collection-templates/${businessObjectId}`, { method: 'DELETE' }),
      onSuccess: refresh,
    }),
  };
}

/** Every business object in catalog order, each knowing which module it is
 *  in: the page counts over this and its filter reads both names. */
export function flattenCollection(
  modules: CollectionModule[],
): Array<{ module: CollectionModule; bo: CollectionObject }> {
  return modules.flatMap((module) => module.businessObjects.map((bo) => ({ module, bo })));
}
