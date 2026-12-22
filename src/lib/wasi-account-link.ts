import { api } from "./client";

/**
 * Opens a one-time Wasi page that needs no Wasi login (connect Facebook Pages, or pay), then calls onReturn once
 * when the user comes back to this tab. The tab is opened during the click so pop-up blockers allow it; the url is
 * used as-is (its # fragment holds the token). popup.closed isn't trusted: a cross-origin page can make it read true.
 */
export async function openWasiLink(purpose: "facebook_pages" | "pay", onReturn: () => void) {
  const tab = window.open("", "_blank");
  if (!tab) throw new Error("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
  tab.opener = null;
  let url: string;
  try {
    ({ url } = await api<{ url: string }>("/api/wasi/account-link", { body: { purpose } }));
  } catch (e) {
    tab.close();
    throw e;
  }
  tab.location.href = url;
  const done = () => {
    clearTimeout(giveUp);
    window.removeEventListener("focus", done);
    onReturn();
  };
  const giveUp = setTimeout(() => window.removeEventListener("focus", done), 30 * 60_000); // the link expires
  window.addEventListener("focus", done);
}
