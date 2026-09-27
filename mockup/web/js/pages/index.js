// Nav order comes from this array; each page declares the roles it serves.
// Adding a page = drop a module in this folder and list it here.

import overview from "./overview.js";
import workspaces from "./workspaces.js";
import rules from "./rules.js";
import models from "./models.js";
import pods from "./pods.js";
import users from "./users.js";
import runs from "./runs.js";
import cloudUpload from "./cloudUpload.js";
import hdlLibrary from "./hdlLibrary.js";
import reportLibrary from "./reportLibrary.js";
import dashboard from "./dashboard.js";
import logs from "./logs.js";

export const PAGES = [
  // Customer accounts see this and nothing else.
  dashboard,
  overview,
  // What people do
  workspaces,
  runs,
  cloudUpload,
  logs,
  // The shared libraries every workspace draws on
  rules,
  reportLibrary,
  hdlLibrary,
  // What administrators configure
  pods,
  users,
  models,
];
