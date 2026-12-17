import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

const DOCUMENT_KIND = "sales-order";
const HEADING_DOWNLOAD = "Sales order download";
const FETCH_TIMEOUT_MS = 25000;

export default async () => {
  render(<Extension />, document.body);
};

function withHttpsDownloadUrl(downloadUrl, token) {
  const url = new URL(String(downloadUrl));
  if (url.protocol !== "https:") {
    url.protocol = "https:";
  }
  url.searchParams.set("token", token);
  return url.toString();
}

function Extension() {
  const { data, close, auth } = shopify;
  const [checking, setChecking] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [readyUrl, setReadyUrl] = useState("");
  const prepRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();

    prepRef.current = (async () => {
      const orderGid = data?.selected?.[0]?.id;
      if (!orderGid) throw new Error("No order selected");
      const orderId = String(orderGid).split("/").pop();
      if (!orderId) throw new Error("Invalid order id");

      const idToken = await auth.idToken();
      if (!idToken) throw new Error("Could not authenticate with Shopify");

      const qs = new URLSearchParams({
        orderId,
        document: DOCUMENT_KIND,
      });
      const res = await fetch(`/extension-document-pdf?${qs}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${idToken}`,
          Accept: "application/json",
        },
        signal: ac.signal,
      });
      let payload = null;
      try {
        payload = await res.json();
      } catch {
        // ignore
      }
      if (!res.ok || !payload?.ok || !payload?.downloadUrl) {
        throw new Error(payload?.error || `Download failed (${res.status})`);
      }

      const url = withHttpsDownloadUrl(payload.downloadUrl, idToken);
      if (!cancelled) {
        setReadyUrl(url);
        setChecking(false);
      }
      return { url, token: idToken };
    })().catch((err) => {
      if (cancelled || err?.name === "AbortError") return null;
      if (!cancelled) {
        setError(err instanceof Error ? err.message : "Something went wrong");
        setChecking(false);
      }
      return null;
    });

    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [auth, data?.selected]);

  const handlePrimary = async () => {
    if (working || checking) return;
    setWorking(true);
    setError("");
    setSaved(false);

    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);

    try {
      const orderGid = data?.selected?.[0]?.id;
      if (!orderGid) throw new Error("No order selected");
      const orderId = String(orderGid).split("/").pop();
      if (!orderId) throw new Error("Invalid order id");

      const idToken = await auth.idToken();
      if (!idToken) throw new Error("Could not authenticate with Shopify");

      const qs = new URLSearchParams({
        orderId,
        document: DOCUMENT_KIND,
      });
      const res = await fetch(`/extension-document-pdf?${qs}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${idToken}`,
          Accept: "application/json",
        },
        signal: ac.signal,
      });
      let payload = null;
      try {
        payload = await res.json();
      } catch {
        // ignore
      }
      if (!res.ok || !payload?.ok || !payload?.downloadUrl) {
        throw new Error(payload?.error || `Download failed (${res.status})`);
      }

      const url = withHttpsDownloadUrl(payload.downloadUrl, idToken);
      open(url, "_blank", "noopener,noreferrer");
      setSaved(true);
    } catch (err) {
      const message =
        err?.name === "AbortError"
          ? "Timed out — try again"
          : err instanceof Error
            ? err.message
            : "Download failed";
      setError(message);
    } finally {
      window.clearTimeout(timer);
      setWorking(false);
    }
  };

  return (
    <s-admin-action heading={HEADING_DOWNLOAD} loading={checking && !error}>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={handlePrimary}
        disabled={working || checking || !readyUrl}
      >
        {working ? "Opening…" : HEADING_DOWNLOAD}
      </s-button>
      <s-button slot="secondary-actions" onClick={() => close()}>
        Cancel
      </s-button>
      {error ? (
        <s-banner heading="Could not continue" tone="critical">
          {error}
        </s-banner>
      ) : checking ? (
        <s-text>Preparing sales order PDF…</s-text>
      ) : saved ? (
        <s-banner heading="Downloading" tone="success">
          PDF downloading — check your downloads folder.
        </s-banner>
      ) : working ? (
        <s-text>Opening download…</s-text>
      ) : (
        <s-banner heading="Sales order download" tone="info">
          Tap to download the sales order PDF.
        </s-banner>
      )}
    </s-admin-action>
  );
}
