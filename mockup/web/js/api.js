// Thin fetch wrapper. The signed-in account travels as a header so the server
// can scope every response; there is no real auth in this mockup.

const USER_KEY = "charlie-user";
let currentUser = "admin";
try {
  currentUser = localStorage.getItem(USER_KEY) || "admin";
} catch (err) {
  /* private mode */
}

export function getUser() {
  return currentUser;
}

export function setUser(username) {
  currentUser = username;
  try {
    localStorage.setItem(USER_KEY, username);
  } catch (err) {
    /* ignore */
  }
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Charlie-User": currentUser,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch (err) {
      throw new ApiError("Server returned a non-JSON response", res.status);
    }
  }
  if (!res.ok) throw new ApiError(payload.error || res.statusText, res.status);
  return payload;
}

export const api = {
  getState: () => request("GET", "/api/state"),

  createWorkspace: (body) => request("POST", "/api/workspaces", body),
  updateWorkspace: (id, body) => request("PATCH", `/api/workspaces/${id}`, body),
  deleteWorkspace: (id) => request("DELETE", `/api/workspaces/${id}`),
  setAttribute: (workspaceId, body) => request("PATCH", `/api/workspaces/${workspaceId}/attributes`, body),

  createPod: (body) => request("POST", "/api/pods", body),
  updatePod: (id, body) => request("PATCH", `/api/pods/${id}`, body),
  deletePod: (id) => request("DELETE", `/api/pods/${id}`),
  testPod: (id) => request("POST", `/api/pods/${id}/test`),
  loadReference: (id, kind, report) => request("POST", `/api/pods/${id}/reference`, { kind, report }),

  // Cloud uploads: the audit, one upload's live status (polled), and a push.
  listUploads: () => request("GET", "/api/uploads"),
  getUpload: (id) => request("GET", `/api/uploads/${id}`),
  createUpload: (body) => request("POST", "/api/uploads", body),
  getLogs: () => request("GET", "/api/logs"),
  saveMiscSetup: (id, body) => request("PUT", `/api/pods/${id}/misc-setup`, body),
  saveTransformationFile: (id, body) => request("PUT", `/api/pods/${id}/transformation-file`, body),
  removeTransformationFile: (id) => request("DELETE", `/api/pods/${id}/transformation-file`),

  saveHdlLibrary: (body) => request("POST", "/api/hdl-library", body),
  deleteHdlTemplate: (id) => request("DELETE", `/api/hdl-library/${id}`),

  createModule: (name) => request("POST", "/api/catalog/modules", { name }),
  editModule: (name, newName) => request("PATCH", "/api/catalog/modules", { name, newName }),
  deleteModule: (name) => request("DELETE", "/api/catalog/modules", { name }),
  reorderModules: (name, before) => request("PATCH", "/api/catalog/modules/reorder", { name, before }),
  createBo: (module, name) => request("POST", "/api/catalog/bos", { module, name }),
  editBo: (module, name, newName) =>
    request("PATCH", "/api/catalog/bos", { module, name, newName }),
  deleteBo: (module, name) => request("DELETE", "/api/catalog/bos", { module, name }),
  reorderBos: (module, name, before) =>
    request("PATCH", "/api/catalog/bos/reorder", { module, name, before }),
  createComponent: (module, bo, name, mandatory, parent) =>
    request("POST", "/api/catalog/components", { module, bo, name, mandatory, parent }),
  editComponent: (module, bo, name, newName, mandatory, parent) =>
    request("PATCH", "/api/catalog/components", { module, bo, name, newName, mandatory, parent }),
  deleteComponent: (module, bo, name) => request("DELETE", "/api/catalog/components", { module, bo, name }),
  reorderComponents: (module, bo, name, before) =>
    request("PATCH", "/api/catalog/components/reorder", { module, bo, name, before }),

  createUser: (body) => request("POST", "/api/users", body),
  updateUser: (id, body) => request("PATCH", `/api/users/${id}`, body),
  deleteUser: (id) => request("DELETE", `/api/users/${id}`),

  createRule: (body) => request("POST", "/api/rules", body),
  updateRule: (id, body) => request("PATCH", `/api/rules/${id}`, body),
  deleteRule: (id) => request("DELETE", `/api/rules/${id}`),
  testRule: (id, component) => request("POST", `/api/rules/${id}/test`, component ? { component } : {}),
  approveRule: (id) => request("POST", `/api/rules/${id}/approve`, {}),
  rejectRule: (id, note) => request("POST", `/api/rules/${id}/reject`, { note }),

  availableRules: (workspaceId, component) =>
    request("GET", `/api/workspaces/${workspaceId}/rules/available?` +
      new URLSearchParams({ component })),
  attachRules: (workspaceId, component, ruleIds) =>
    request("POST", `/api/workspaces/${workspaceId}/rules`, { component, ruleIds }),
  detachRule: (workspaceId, ruleId, component) =>
    request("DELETE", `/api/workspaces/${workspaceId}/rules/${ruleId}?` +
      new URLSearchParams({ component })),
  toggleWorkspaceRule: (workspaceId, ruleId, component, isActive) =>
    request("PATCH", `/api/workspaces/${workspaceId}/rules/${ruleId}`, { component, isActive }),

  createRun: (body) => request("POST", "/api/runs", body),

  getSchema: (module, bo, component) =>
    request("GET", "/api/schema?" + new URLSearchParams({ module, bo, component })),
  verifySql: (body) => request("POST", "/api/sql/verify", body),
  sqlFields: (params) => request("GET", "/api/sql/fields?" + new URLSearchParams(params)),
  buildSql: (body) => request("POST", "/api/sql/build", body),
  previewRule: (id, component) =>
    request("GET", `/api/rules/${id}/preview?` + new URLSearchParams(component ? { component } : {})),
  generateSql: (body) => request("POST", "/api/ai/sql", body),
  updateModel: (id, body) => request("PATCH", `/api/models/${id}`, body),

  reset: () => request("POST", "/api/reset"),
};
