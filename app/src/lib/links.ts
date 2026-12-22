// Addresses outside the app, in one place.

export const REPO_URL = "https://github.com/Goldcote/FloorGuard";
/** The issue form a project fills in to be among the first pledges. */
export const INTEREST_URL = `${REPO_URL}/issues/new?template=pledge.yml`;
/** What a collection's team would do, what it costs, and what to check first. */
export const GUIDE_URL = `${REPO_URL}/blob/main/docs/FOR-COLLECTIONS.md`;
/** The step for contracts that keep a list of who may move their tokens. */
export const LIST_STEP_URL = `${GUIDE_URL}#if-your-contract-keeps-a-list`;

/**
 * Where this build is hosted, with a trailing slash ("" when it was not said). A hosted build also has
 * one small page per collection (scripts/site.ts), so that a shared link shows a picture.
 */
const PUBLIC_URL: string = import.meta.env?.VITE_PUBLIC_URL ?? "";

/** A page's link for sharing: its small page on a hosted build, the page itself on any other. */
const shareLink = (page: string, path: string, publicUrl: string): string =>
  publicUrl !== "" ? `${publicUrl.replace(/\/*$/, "/")}${page}/` : `${window.location.origin}${window.location.pathname}#${path}`;

/** The link to a collection's floor check, for sharing. */
export const checkLink = (slug: string, publicUrl = PUBLIC_URL): string => shareLink(`c/${slug}`, `/check?c=${slug}`, publicUrl);

/** The link to the royalty report, for sharing. */
export const reportLink = (publicUrl = PUBLIC_URL): string => shareLink("royalties", "/royalties", publicUrl);

/** Opens a post for the visitor to read, change and send themselves. */
export const postLink = (text: string, url: string): string => `https://x.com/intent/post?${new URLSearchParams({ text, url })}`;
