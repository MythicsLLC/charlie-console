/* Data collection templates: the tree the customer is asked to fill in, and
 * the workbook each business object on it is collected in. Types mirror the
 * `Collection*` models in apps/api/charlie/schemas/core.py.
 *
 * Its own tree, not the HDL catalog's: it starts as a copy of it and is
 * maintained here from then on, so nothing in this file reads `catalog.ts`. */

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

/** One business object on the page, and the workbook if it has one. */
export interface CollectionObject {
  id: number;
  moduleId: number;
  name: string;
  position: number;
  template: CollectionTemplate | null;
}

export interface CollectionModule {
  id: number;
  name: string;
  position: number;
  businessObjects: CollectionObject[];
}

export const keys = { collection: ['collection-templates'] as const };

const BASE = '/api/collection-templates';

export const useCollectionTemplates = (enabled = true) =>
  useQuery({
    queryKey: keys.collection,
    queryFn: () => api<CollectionModule[]>(BASE),
    enabled,
  });

/** Where the browser fetches the file from. A plain link, not `api()`: a
 *  download is the browser's own job, and a GET carries no CSRF token. */
export const collectionTemplateUrl = (businessObjectId: number): string =>
  withBase(`${BASE}/business-objects/${businessObjectId}/template/file`);

/** Everything an administrator does here. One hook rather than one per verb:
 *  every change answers with the whole tree, so they all end the same way. */
export function useCollectionActions() {
  const client = useQueryClient();
  const tree = (path: string, init: { method: string; body?: unknown }) => api<CollectionModule[]>(path, init);
  const held = () => client.invalidateQueries({ queryKey: [...keys.collection] });
  // Every change answers with the tree as it now stands, so the page has
  // the new one before the refetch would have come back.
  const kept = (modules: CollectionModule[]) => client.setQueryData(keys.collection, modules);

  return {
    addModule: useMutation({
      mutationFn: (name: string) => tree(`${BASE}/modules`, { method: 'POST', body: { name } }),
      onSuccess: kept,
    }),
    renameModule: useMutation({
      mutationFn: ({ id, name }: { id: number; name: string }) =>
        tree(`${BASE}/modules/${id}`, { method: 'PATCH', body: { name } }),
      onSuccess: kept,
    }),
    removeModule: useMutation({
      mutationFn: (id: number) => api<void>(`${BASE}/modules/${id}`, { method: 'DELETE' }),
      onSuccess: held,
    }),
    addObject: useMutation({
      mutationFn: ({ moduleId, name }: { moduleId: number; name: string }) =>
        tree(`${BASE}/modules/${moduleId}/business-objects`, { method: 'POST', body: { name } }),
      onSuccess: kept,
    }),
    updateObject: useMutation({
      mutationFn: ({ id, name, moduleId }: { id: number; name: string; moduleId?: number }) =>
        tree(`${BASE}/business-objects/${id}`, { method: 'PATCH', body: { name, moduleId } }),
      onSuccess: kept,
    }),
    removeObject: useMutation({
      mutationFn: (id: number) => api<void>(`${BASE}/business-objects/${id}`, { method: 'DELETE' }),
      onSuccess: held,
    }),
    upload: useMutation({
      mutationFn: ({ businessObjectId, file }: { businessObjectId: number; file: File }) => {
        const body = new FormData();
        body.append('file', file);
        return tree(`${BASE}/business-objects/${businessObjectId}/template`, { method: 'PUT', body });
      },
      onSuccess: kept,
    }),
    removeTemplate: useMutation({
      mutationFn: (businessObjectId: number) =>
        api<void>(`${BASE}/business-objects/${businessObjectId}/template`, { method: 'DELETE' }),
      onSuccess: held,
    }),
  };
}

/** Every business object in tree order, each knowing which module it is in:
 *  the page counts over this and its filter reads both names. */
export function flattenCollection(
  modules: CollectionModule[],
): Array<{ module: CollectionModule; bo: CollectionObject }> {
  return modules.flatMap((module) => module.businessObjects.map((bo) => ({ module, bo })));
}
