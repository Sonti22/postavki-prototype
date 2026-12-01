import json
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.error import URLError

import refresh_catalog


OLD_DATE = "2025-01-02"


def source(identifier, **contacts):
    return {
        "id": identifier,
        "name": f"Supplier {identifier}",
        "category": "dairy",
        "products": ["Концентрированное молоко"],
        "city": "Тула",
        "region": "Тульская область",
        "sources": [{"label": "Contacts", "url": f"https://{identifier}.example.com/contacts"}],
        **({"contactSelection": contacts} if contacts else {}),
    }


def previous_record(record):
    return {key: value for key, value in record.items() if key != "contactSelection"} | record.get("contactSelection", {})


def run_refresh(sources, previous, pages):
    def fetch(url):
        result = pages[url]
        if isinstance(result, Exception):
            raise result
        return result

    with TemporaryDirectory() as directory:
        registry = Path(directory) / "sources.jsonl"
        snapshot = Path(directory) / "suppliers.json"
        registry.write_text("\n".join(json.dumps(record) for record in sources), encoding="utf-8")
        if previous is not None:
            snapshot.write_text(json.dumps({"updatedAt": OLD_DATE, "suppliers": previous}), encoding="utf-8")
        with (
            patch.multiple(refresh_catalog, SOURCES=registry, SNAPSHOT=snapshot, fetch_page=fetch),
            patch("sys.argv", ["refresh_catalog.py"]),
            redirect_stdout(StringIO()),
            redirect_stderr(StringIO()),
        ):
            result = refresh_catalog.main()
        return result, json.loads(snapshot.read_text(encoding="utf-8")) if snapshot.exists() else None


class RefreshCatalogTests(unittest.TestCase):
    def test_partial_refresh_keeps_previously_verified_secondary_email_and_date(self):
        first = source("first", email="sales@first.example.com", phone="+7 (4872) 00-00-01")
        second = source("second")
        secondary_url = "https://first.example.com/distribution"
        first["sources"].append({"label": "Distribution", "url": secondary_url})
        old_first = previous_record(first)
        code, current = run_refresh([first, second], [old_first, previous_record(second)], {
            first["sources"][0]["url"]: "<a href='tel:+74872000001'>Phone</a>",
            secondary_url: URLError("temporary network failure"),
            second["sources"][0]["url"]: "<h1>Supplier second</h1>",
        })
        self.assertEqual(code, 0)
        self.assertEqual(current["updatedAt"], OLD_DATE)
        self.assertEqual(current["suppliers"][0]["email"], old_first["email"])
        self.assertEqual(current["suppliers"][0]["phone"], "+7 (487) 200-00-01")

    def test_successful_http_placeholder_does_not_replace_previous_card(self):
        record = source("blocked", email="sales@blocked.example.com")
        old = previous_record(record)
        for page in (
            "<title>Just a moment...</title><p>sales@blocked.example.com</p>",
            "<title>Welcome</title><p>The requested service is being prepared.</p>",
        ):
            with self.subTest(page=page):
                code, current = run_refresh([record], [old], {record["sources"][0]["url"]: page})
                self.assertEqual(code, 1)
                self.assertEqual(current, {"updatedAt": OLD_DATE, "suppliers": [old]})

    def test_confirmed_disappearance_is_written_for_one_supplier(self):
        record = source("removed", email="sales@removed.example.com", phone="+7 (487) 200-00-01")
        available = "<h1>Supplier removed</h1><p>For wholesale inquiries, use our contact form.</p>"
        code, current = run_refresh([record], [previous_record(record)], {record["sources"][0]["url"]: available})
        self.assertEqual(code, 0)
        self.assertNotEqual(current["updatedAt"], OLD_DATE)
        self.assertNotIn("email", current["suppliers"][0])
        self.assertNotIn("phone", current["suppliers"][0])

    def test_contact_free_source_requires_company_or_product_evidence(self):
        record = source("parked")
        available = source("available")
        code, current = run_refresh([record, available], None, {
            record["sources"][0]["url"]: "<p>Welcome to your new site.</p>",
            available["sources"][0]["url"]: "<h1>Supplier available</h1>",
        })
        self.assertEqual(code, 1)
        self.assertIsNone(current)

    def test_full_refresh_writes_only_selected_visible_business_contacts(self):
        record = source("selected", email="sales@selected.example.com")
        record["phone"] = "+7 (487) 200-00-01"
        public = "<p>info@selected.example.com</p><a href='MAILTO:Sales@Selected.Example.Com'>Sales</a>"
        code, current = run_refresh([record], [previous_record(record)], {record["sources"][0]["url"]: public})
        self.assertEqual(code, 0)
        self.assertNotEqual(current["updatedAt"], OLD_DATE)
        self.assertEqual(current["suppliers"][0]["email"], "sales@selected.example.com")
        self.assertNotIn("phone", current["suppliers"][0])


if __name__ == "__main__":
    unittest.main()
