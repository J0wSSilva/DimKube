import type { ContainerMetrics, MetricsState, Quantities, ResourceMetrics } from "../types";
import { formatBytes, formatCpu, formatShare } from "../lib/metrics-contract";
import { useI18n } from "../lib/i18n-context";
import type { Language, MessageKey } from "../lib/i18n";

const STATE_TITLES: Record<MetricsState, MessageKey> = {
  available: "mp.available",
  "api-missing": "mp.apiMissing",
  denied: "mp.denied",
  "not-collected": "mp.notCollected",
  unavailable: "mp.unavailable",
};
const ROLE: Record<"container" | "init" | "ephemeral", MessageKey> = {
  container: "mp.roleContainer",
  init: "mp.roleInit",
  ephemeral: "mp.roleEphemeral",
};

type Pick = (quantities: Quantities) => number | null;
const cpu: Pick = (q) => q.cpuNano;
const memory: Pick = (q) => q.memoryBytes;

function Row({
  label,
  usage,
  requests,
  limits,
  pick,
  format,
  language,
}: {
  label: string;
  usage: Quantities;
  requests: Quantities;
  limits: Quantities;
  pick: Pick;
  format: (value: number | null) => string;
  language: Language;
}) {
  return (
    <tr>
      <td>{label}</td>
      <td>{format(pick(usage))}</td>
      <td>{format(pick(requests))}</td>
      <td>{format(pick(limits))}</td>
      <td>{formatShare(pick(usage), pick(requests), language)}</td>
      <td>{formatShare(pick(usage), pick(limits), language)}</td>
    </tr>
  );
}

function PodTable({
  title,
  metrics,
  pick,
  format,
}: {
  title: string;
  metrics: ResourceMetrics;
  pick: Pick;
  format: (value: number | null) => string;
}) {
  const { t, language } = useI18n();
  return (
    <table aria-label={title}>
      <thead>
        <tr>
          <th>{t("mp.container")}</th>
          <th>{t("mp.usage")}</th>
          <th>{t("mp.request")}</th>
          <th>{t("mp.limit")}</th>
          <th>{t("mp.usageRequest")}</th>
          <th>{t("mp.usageLimit")}</th>
        </tr>
      </thead>
      <tbody>
        {metrics.containers.map((item: ContainerMetrics) => (
          <Row
            key={item.kind + "/" + item.name}
            label={`${item.name} (${t(ROLE[item.kind])})${item.reported ? "" : ` · ${t("mp.noSample")}`}`}
            usage={item.usage}
            requests={item.requests}
            limits={item.limits}
            pick={pick}
            format={format}
            language={language}
          />
        ))}
        <Row
          label={metrics.usagePartial ? t("mp.totalPartial") : t("mp.total")}
          usage={metrics.usage}
          requests={metrics.requests}
          limits={metrics.limits}
          pick={pick}
          format={format}
          language={language}
        />
      </tbody>
    </table>
  );
}

/**
 * Current CPU and memory of the Pod or Node this tab is bound to, next to what the object
 * declares. Read on request only. A figure the cluster did not report or declare is shown as an
 * em dash, never as zero, and each way the metrics can be missing says what it is.
 */
export function MetricsPanel({
  node,
  metrics,
  loading,
  error,
  onLoad,
}: {
  node: boolean;
  metrics: ResourceMetrics | null;
  loading: boolean;
  error: string | null;
  onLoad: () => void;
}) {
  const { t, tb, language } = useI18n();
  return (
    <section aria-label={t("mp.label")}>
      <h2>{t("mp.title")}</h2>
      <p>
        {t("mp.helpUsage")} {node ? t("mp.helpNode") : t("mp.helpPod")} {t("mp.helpDash")}
      </p>
      <button type="button" className="btn" disabled={loading} onClick={onLoad}>
        {loading ? t("mp.loading") : t("mp.load")}
      </button>
      {loading && <p role="status">{t("mp.querying")}</p>}
      {error && <p role="alert">{tb(error)}</p>}
      {metrics && (
        <>
          <p
            role={metrics.state === "available" ? "status" : "alert"}
            aria-label={t("mp.stateLabel")}
            data-state={metrics.state}
          >
            {t(STATE_TITLES[metrics.state])}
            {metrics.message ? " · " + tb(metrics.message) : ""}
          </p>
          {metrics.state === "available" && (
            <>
              <p>
                {metrics.collectedAt
                  ? t("mp.sampleAt", { time: metrics.collectedAt })
                  : t("mp.sampleNoTime")}
                {metrics.windowSeconds
                  ? ` · ${t("mp.window", { seconds: metrics.windowSeconds })}`
                  : ""}
              </p>
              {node ? (
                <table aria-label={t("mp.nodeTable")}>
                  <thead>
                    <tr>
                      <th>{t("mp.resource")}</th>
                      <th>{t("mp.usage")}</th>
                      <th>Allocatable</th>
                      <th>{t("mp.capacity")}</th>
                      <th>{t("mp.usageAllocatable")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>CPU</td>
                      <td>{formatCpu(metrics.usage.cpuNano, language)}</td>
                      <td>{formatCpu(metrics.allocatable.cpuNano, language)}</td>
                      <td>{formatCpu(metrics.capacity.cpuNano, language)}</td>
                      <td>
                        {formatShare(metrics.usage.cpuNano, metrics.allocatable.cpuNano, language)}
                      </td>
                    </tr>
                    <tr>
                      <td>{t("mp.memory")}</td>
                      <td>{formatBytes(metrics.usage.memoryBytes, language)}</td>
                      <td>{formatBytes(metrics.allocatable.memoryBytes, language)}</td>
                      <td>{formatBytes(metrics.capacity.memoryBytes, language)}</td>
                      <td>
                        {formatShare(
                          metrics.usage.memoryBytes,
                          metrics.allocatable.memoryBytes,
                          language,
                        )}
                      </td>
                    </tr>
                  </tbody>
                </table>
              ) : (
                <>
                  {metrics.usagePartial && <p role="alert">{t("mp.partial")}</p>}
                  <h3>CPU</h3>
                  <PodTable
                    title={t("mp.cpuByContainer")}
                    metrics={metrics}
                    pick={cpu}
                    format={(value) => formatCpu(value, language)}
                  />
                  <h3>{t("mp.memory")}</h3>
                  <PodTable
                    title={t("mp.memoryByContainer")}
                    metrics={metrics}
                    pick={memory}
                    format={(value) => formatBytes(value, language)}
                  />
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
