# Product usage data

Fox has no bundled product telemetry collector. With no collector configured, Fox keeps usage events, automatic error reports, and agent feedback local, including after upgrading with a saved telemetry choice.

## Configure a product telemetry collector

A host administrator can set a collector with `T3CODE_TELEMETRY_HOST`. A configured host posts events to that collector's `/v2/events` according to its telemetry settings. Fox ignores collectors under `t3.codes`.

## Agent feedback

In **Settings → Maintenance → Agent feedback**, choose **When I ask** to review reports you request before saving them, or **Automatic** to also let agents report problems on their own. When you review a report, you can choose to include the conversation.

Reports are saved on the host running the agent. The host can also send them to its configured collector if telemetry allows. Use `fox-app feedback list` on the host to inspect saved reports.

## Export diagnostics to your own OpenTelemetry receiver

Set an OTLP endpoint in **Settings → Diagnostics**, or use the standard `OTEL_EXPORTER_OTLP_ENDPOINT` environment variable.

The upstream T3 Code mobile app and T3 Connect have their own service settings.
