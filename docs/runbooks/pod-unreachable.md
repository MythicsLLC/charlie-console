# Pod unreachable or refusing

**Signs:** **Test** on the Pods page says *Unreachable* or *Rejected*, a push
fails at "Upload to UCM", or a report load says BI Publisher refused.

| What it says | Meaning | Fix |
| --- | --- | --- |
| `Timed out connecting` / `Could not connect` | The server cannot reach the pod | Pod URL right? Oracle maintenance window? The server's outbound firewall (HTTPS to `*.oraclecloud.com`) |
| `resolves to a non-public address` | The URL points inside a private network | Use the pod's public URL; Charlie never sends credentials to private addresses |
| `The pod rejected the service account's password` (401) | Wrong or expired password | Pods → Edit → new password → Test ([rotation](pod-credential-rotation.md)) |
| `lacks the HCM Data Loader role` (403) | Password right, role missing | Grant the Human Capital Management Integration Specialist role (or a custom copy) |
| `BI Publisher refused … ExternalReportWSSService answered 401; v2/ReportService: …` | No BI role, or no access to that folder | Grant a BI role that can run reports and read the report's folder |
| `The pod redirected to …` | The URL is a login page, not the pod | Use the `https://<pod>.fa.<region>.oraclecloud.com` base URL |

After a fix, **Test** the pod: pushes and report loads require *Connected*.
