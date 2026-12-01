"""Refresh public business contacts from the reviewed supplier source list."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from urllib.robotparser import RobotFileParser

ROOT = Path(__file__).resolve().parents[1]
SOURCES = ROOT / "data" / "sources.jsonl"
SNAPSHOT = ROOT / "data" / "suppliers.json"
USER_AGENT = "PostavkiCatalog/1.0"
RESPONSE_LIMIT = 4_000_000
CATEGORIES = {"dairy", "meat", "produce", "grocery", "frozen", "packaging"}
TERM_FIELDS = {"minimum", "price", "documents", "delivery"}
EMAIL = re.compile(r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}", re.I)
PHONE = re.compile(r"(?<![\d+])(?:\+?7|8)[ \t().\-–—]*(?:\d[ \t().\-–—]*){9}\d(?!\d)")


class ContactPage(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.chunks = []
        self.skip_content = False

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.skip_content = True
        if tag == "a":
            href = dict(attrs).get("href") or ""
            if href.startswith(("mailto:", "tel:")):
                address = unquote(href.split(":", 1)[1]).split("?", 1)[0]
                self.chunks.append(address)

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.skip_content = False

    def handle_data(self, data):
        if not self.skip_content:
            self.chunks.append(data)


def phone_digits(phone):
    digits = re.sub(r"\D", "", phone)
    if len(digits) == 11 and digits[0] in "78":
        return "7" + digits[1:]
    return ""


def extract_contacts(html):
    page = ContactPage()
    page.feed(html)
    visible = " ".join(page.chunks).replace("\u00a0", " ").replace("\u202f", " ")
    phones = {phone_digits(phone) for phone in PHONE.findall(visible)}
    return phones, {email.lower() for email in EMAIL.findall(visible)}


class SameSiteRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, message, headers, new_url):
        old = urlsplit(req.full_url)
        new = urlsplit(new_url)
        if new.scheme != "https" or new.netloc.removeprefix("www.") != old.netloc.removeprefix("www."):
            raise URLError("redirect to another site or protocol")
        return super().redirect_request(req, fp, code, message, headers, new_url)


def fetch(url, limit=RESPONSE_LIMIT):
    request = Request(url, headers={"User-Agent": USER_AGENT})
    with build_opener(SameSiteRedirects()).open(request, timeout=7) as response:
        body = response.read(limit + 1)
        if len(body) > limit:
            raise ValueError("response exceeds size limit")
        encoding = response.headers.get_content_charset() or "utf-8"
        return body.decode(encoding, errors="replace")


def fetch_page(url):
    host = urlsplit(url).netloc
    try:
        rules = fetch(f"https://{host}/robots.txt", 256_000)
    except HTTPError as error:
        if error.code not in {404, 410}:
            raise
    else:
        robots = RobotFileParser()
        robots.parse(rules.splitlines())
        if not robots.can_fetch(USER_AGENT, url):
            raise ValueError("robots.txt disallows collection")
    return fetch(url)


def refresh_one(source):
    record = {key: value for key, value in source.items() if key != "contactSelection"}
    phones = set()
    emails = set()
    warnings = []
    primary_url = record["sources"][0]["url"]
    for evidence in record["sources"]:
        url = evidence["url"]
        try:
            page_phones, page_emails = extract_contacts(fetch_page(url))
        except (OSError, ValueError, LookupError) as error:
            if url == primary_url:
                return None, [str(error)]
            warnings.append(f"additional source unavailable: {error}")
            continue
        phones.update(page_phones)
        emails.update(page_emails)

    selection = source.get("contactSelection", {})
    if expected_phone := selection.get("phone"):
        phone = phone_digits(expected_phone)
        if phone in phones:
            record["phone"] = f"+7 ({phone[1:4]}) {phone[4:7]}-{phone[7:9]}-{phone[9:]}"
        else:
            warnings.append("selected business phone not found")
    if expected_email := selection.get("email"):
        email = expected_email.lower()
        if email in emails:
            record["email"] = email
        else:
            warnings.append("selected business email not found")
    return record, warnings


def nonblank(value):
    return isinstance(value, str) and bool(value.strip())


def string_list(value):
    return isinstance(value, list) and bool(value) and all(map(nonblank, value))


def valid_url(value):
    if not nonblank(value):
        return False
    parsed = urlsplit(value)
    return parsed.scheme == "https" and bool(parsed.hostname) and parsed.username is None


def validate(snapshot):
    datetime.strptime(snapshot["updatedAt"], "%Y-%m-%d")
    records = snapshot["suppliers"]
    if not isinstance(records, list) or not records:
        raise ValueError("catalog must contain at least one supplier")
    seen = set()
    for record in records:
        identifier = record.get("id", "")
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", identifier) or identifier in seen:
            raise ValueError(f"{identifier!r}: missing or duplicate id")
        seen.add(identifier)
        for field in ("name", "city", "region"):
            if not nonblank(record.get(field)):
                raise ValueError(f"{identifier}: {field} is required")
        if record.get("category") not in CATEGORIES or not string_list(record.get("products")):
            raise ValueError(f"{identifier}: invalid category or product list")
        for field in ("categories", "coverage"):
            if field in record and not string_list(record[field]):
                raise ValueError(f"{identifier}: invalid {field} list")
        if set(record.get("categories", [])) - CATEGORIES:
            raise ValueError(f"{identifier}: unknown additional category")
        if "nationwide" in record and not isinstance(record["nationwide"], bool):
            raise ValueError(f"{identifier}: nationwide must be a boolean")
        if "terms" in record:
            terms = record["terms"]
            if set(terms) - TERM_FIELDS or not all(map(nonblank, terms.values())):
                raise ValueError(f"{identifier}: invalid terms")
        sources = record.get("sources")
        if not sources or not all(valid_url(item.get("url")) and nonblank(item.get("label")) for item in sources):
            raise ValueError(f"{identifier}: missing or invalid sources")
        if "website" in record and not valid_url(record["website"]):
            raise ValueError(f"{identifier}: invalid website")
        if "email" in record and not EMAIL.fullmatch(record["email"]):
            raise ValueError(f"{identifier}: invalid email")
        if "phone" in record and not phone_digits(record["phone"]):
            raise ValueError(f"{identifier}: invalid phone")


def write_snapshot(snapshot):
    staging = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=SNAPSHOT.parent, delete=False) as handle:
            staging = Path(handle.name)
            json.dump(snapshot, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        staging.replace(SNAPSHOT)
    finally:
        if staging:
            staging.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="validate the local snapshot without network access")
    args = parser.parse_args()
    previous = json.loads(SNAPSHOT.read_text(encoding="utf-8")) if SNAPSHOT.is_file() else None
    if args.check:
        if not previous:
            parser.error("snapshot is missing")
        validate(previous)
        print(f"Snapshot is valid: {len(previous['suppliers'])} suppliers")
        return 0

    source_list = [json.loads(line) for line in SOURCES.read_text(encoding="utf-8").splitlines() if line.strip()]
    updated_at = datetime.now(timezone(timedelta(hours=3))).date().isoformat()
    validate({"updatedAt": updated_at, "suppliers": source_list})
    old_records = {record["id"]: record for record in previous["suppliers"]} if previous else {}
    records = []
    fetched = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        for source, (record, warnings) in zip(source_list, pool.map(refresh_one, source_list), strict=True):
            identifier = source["id"]
            for warning in warnings:
                print(f"{identifier}: {warning}", file=sys.stderr)
            if record is None:
                if identifier in old_records:
                    records.append(old_records[identifier])
                continue
            fetched += 1
            records.append(record)
    if not fetched:
        print("No supplier sources updated. Existing snapshot preserved.", file=sys.stderr)
        return 1

    snapshot = {"updatedAt": updated_at, "suppliers": records}
    validate(snapshot)
    write_snapshot(snapshot)
    print(f"Snapshot updated: {fetched} fetched, {len(records) - fetched} retained, {len(records)} total")
    return 0


if __name__ == "__main__":
    sys.exit(main())
