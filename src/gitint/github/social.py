"""An account's links to its other accounts: the ones it declares on GitHub
(social accounts, X handle, blog) and the ones its bio and profile README point to.

A profile README is full of links (badges, stats cards, pinned repos), so only
links to a known site's profile page are kept: a LinkedIn /in/ page, an X
account, a Mastodon handle… not a site's home or a share button.
"""
from __future__ import annotations

import re
from urllib.parse import unquote, urlsplit

from ..scan.emails import EMAIL_RE

_URL_RE = re.compile(r"(?:https?://|www\.)[^\s<>()\"'`\[\]{}|\\^]+", re.I)
_HANDLE = r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}"

# Words that follow a site's host but are not an account: share buttons, search…
_RESERVED = {
    "share", "sharer", "sharer.php", "intent", "home", "search", "hashtag", "explore",
    "login", "signup", "join", "watch", "embed", "about", "help", "settings", "i",
    "shareArticle".lower(), "feed", "posts", "status", "p", "reel", "tags", "topics",
    "trending", "notifications", "messages", "privacy", "terms", "legal", "jobs",
    "company-beta", "pulse", "groups", "events", "results", "channel", "c", "playlist",
}

# (site, host pattern, path pattern whose first group is the handle). First match wins.
_SITES: list[tuple[str, re.Pattern, re.Pattern]] = [
    (site, re.compile(host + r"$", re.I), re.compile(path, re.I))
    for site, host, path in [
        ("X", r"(?:mobile\.)?(?:twitter|x)\.com", rf"^/({_HANDLE})/?$"),
        ("LinkedIn", r"(?:[a-z]{2}\.)?linkedin\.com", rf"^/(?:in|company|pub|school)/([^/?#]+)/?"),
        ("Bluesky", r"bsky\.app", rf"^/profile/([^/?#]+)/?$"),
        ("YouTube", r"(?:m\.)?youtube\.com", rf"^/(?:@|user/|c/|channel/)({_HANDLE})/?$"),
        ("Instagram", r"instagram\.com", rf"^/({_HANDLE})/?$"),
        ("Facebook", r"(?:m\.)?facebook\.com|fb\.com", rf"^/({_HANDLE})/?$"),
        ("Threads", r"threads\.(?:net|com)", rf"^/@({_HANDLE})/?$"),
        ("TikTok", r"tiktok\.com", rf"^/@({_HANDLE})/?$"),
        ("Reddit", r"(?:old\.|new\.)?reddit\.com", rf"^/(?:u|user)/({_HANDLE})/?"),
        ("Medium", r"medium\.com", rf"^/@({_HANDLE})/?$"),
        ("Medium", r"([a-z0-9-]+)\.medium\.com", r"^/?$"),
        ("dev.to", r"dev\.to", rf"^/({_HANDLE})/?$"),
        ("Hashnode", r"hashnode\.com", rf"^/@({_HANDLE})/?$"),
        ("Stack Overflow", r"stackoverflow\.com", r"^/users/(\d+(?:/[^/?#]+)?)/?$"),
        ("Keybase", r"keybase\.io", rf"^/({_HANDLE})/?$"),
        ("Telegram", r"t\.me|telegram\.me", rf"^/({_HANDLE})/?$"),
        ("Discord", r"discord(?:app)?\.com", r"^/users/(\d+)/?$"),
        ("Twitch", r"twitch\.tv", rf"^/({_HANDLE})/?$"),
        ("GitLab", r"gitlab\.com", rf"^/({_HANDLE})/?$"),
        ("Codeberg", r"codeberg\.org", rf"^/({_HANDLE})/?$"),
        ("Hugging Face", r"huggingface\.co", rf"^/({_HANDLE})/?$"),
        ("Kaggle", r"kaggle\.com", rf"^/({_HANDLE})/?$"),
        ("LeetCode", r"leetcode\.com", rf"^/(?:u/)?({_HANDLE})/?$"),
        ("CodePen", r"codepen\.io", rf"^/({_HANDLE})/?$"),
        ("HackerOne", r"hackerone\.com", rf"^/({_HANDLE})/?$"),
        ("Bugcrowd", r"bugcrowd\.com", rf"^/({_HANDLE})/?$"),
        ("TryHackMe", r"tryhackme\.com", rf"^/p/({_HANDLE})/?$"),
        ("Hack The Box", r"(?:app\.)?hackthebox\.(?:com|eu)", r"^/(?:profile|users)/(\d+)/?$"),
        ("Patreon", r"patreon\.com", rf"^/({_HANDLE})/?$"),
        ("Ko-fi", r"ko-fi\.com", rf"^/({_HANDLE})/?$"),
        ("Buy Me a Coffee", r"buymeacoffee\.com", rf"^/({_HANDLE})/?$"),
        ("Product Hunt", r"producthunt\.com", rf"^/@({_HANDLE})/?$"),
        ("Dribbble", r"dribbble\.com", rf"^/({_HANDLE})/?$"),
        ("Behance", r"behance\.net", rf"^/({_HANDLE})/?$"),
        ("Linktree", r"linktr\.ee", rf"^/({_HANDLE})/?$"),
        # Mastodon and the like: /@handle on an instance. Not on the sites above,
        # which use /@ for their own accounts.
        ("Mastodon", r"(?:[a-z0-9-]+\.)*(?:mastodon\.[a-z.]+|mstdn\.[a-z.]+|fosstodon\.org|"
                     r"hachyderm\.io|infosec\.exchange|techhub\.social|mas\.to|"
                     r"[a-z0-9-]+\.social)", rf"^/@({_HANDLE})/?$"),
    ]
]

# GitHub's names for the social accounts it knows; anything else is "generic".
_PROVIDERS = {"twitter": "X", "linkedin": "LinkedIn", "bluesky": "Bluesky",
              "facebook": "Facebook", "instagram": "Instagram", "youtube": "YouTube",
              "reddit": "Reddit", "mastodon": "Mastodon", "twitch": "Twitch",
              "npm": "npm", "hometown": "Mastodon"}


def match(url: str) -> tuple[str, str] | None:
    """(site, handle) when `url` is a profile page on a site GitInt knows."""
    try:
        parts = urlsplit(url if "://" in url else f"https://{url}")
    except ValueError:
        return None
    host = (parts.hostname or "").lower().removeprefix("www.")
    path = unquote(parts.path or "/")
    for site, host_re, path_re in _SITES:
        h = host_re.match(host)
        if not h:
            continue
        p = path_re.match(path)
        if not p:
            return None  # a known site, but not an account page
        handle = p.group(1) if p.groups() else (h.group(1) if h.groups() else "")
        if not handle or handle.lower() in _RESERVED:
            return None
        if site == "Mastodon":
            handle = f"{handle}@{host}"
        return site, handle
    return None


def _clean(url: str) -> str:
    url = url.rstrip(".,;:!?*_~")
    if url.lower().startswith("www."):
        url = "https://" + url
    return url


def _key(url: str) -> str:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower().removeprefix("www.").replace("twitter.com", "x.com")
    return host + parts.path.rstrip("/").lower()


class Links:
    """Profile links gathered from several places, each kept once."""

    def __init__(self) -> None:
        self.items: list[dict] = []
        self._seen: dict[str, dict] = {}

    def add(self, url: str, origin: str, site: str | None = None) -> None:
        url = _clean(url)
        found = match(url)
        if found is None and site is None:
            return
        site, handle = found if found else (site, urlsplit(url).path.strip("/"))
        key = _key(url)
        if key in self._seen:
            item = self._seen[key]
            if origin not in item["from"]:
                item["from"].append(origin)
            return
        item = {"site": site, "handle": handle, "url": url, "from": [origin]}
        self._seen[key] = item
        self.items.append(item)

    def add_text(self, text: str, origin: str) -> None:
        for url in _URL_RE.findall(text or ""):
            self.add(url, origin)


def gather(profile: dict, social: list[dict], readme: str) -> list[dict]:
    """The account's links: declared on GitHub first, then from its bio and README."""
    links = Links()
    for s in social:
        url = s.get("url") if isinstance(s, dict) else None
        if not url:
            continue
        provider = str(s.get("provider") or "generic")
        site = _PROVIDERS.get(provider) or (urlsplit(url).hostname or url).removeprefix("www.")
        links.add(url, "profile", site=site)
    if profile.get("twitter_username"):
        links.add(f"https://x.com/{profile['twitter_username']}", "profile")
    if profile.get("blog"):
        links.add(profile["blog"], "profile")
    links.add_text(profile.get("bio") or "", "bio")
    links.add_text(readme, "README")
    return links.items


def readme_emails(readme: str) -> list[str]:
    """Email addresses a profile README gives, in mailto: links or as text."""
    found = (m.lower() for m in EMAIL_RE.findall(readme or ""))
    # "logo@2x.png" looks like an address.
    return list(dict.fromkeys(m for m in found if not _ASSET_RE.search(m)))


_ASSET_RE = re.compile(r"\.(?:png|jpe?g|gif|svg|webp|ico|bmp|avif)$", re.I)
