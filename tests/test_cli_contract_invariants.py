from pathlib import Path
import re
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
FORBIDDEN_STRIPE_PATTERNS = (
    re.compile(r'STRIPE_SECRET_KEY'),
    re.compile(r'STRIPE_WEBHOOK_SECRET'),
    re.compile(r'\bsk_(?:test|live)_[A-Za-z0-9]+'),
    re.compile(r'\bwhsec_[A-Za-z0-9]+'),
)


class CliContractInvariantTests(unittest.TestCase):
    def test_scripts_contain_zero_synthetic_stripe_credentials(self):
        for path in sorted((REPO_ROOT / 'scripts').glob('*.py')):
            content = path.read_text(encoding='utf-8')
            for pattern in FORBIDDEN_STRIPE_PATTERNS:
                with self.subTest(file=path.name, pattern=pattern.pattern):
                    self.assertIsNone(
                        pattern.search(content),
                        f'{path.name} must not require or inject Stripe credentials',
                    )

    def test_distribution_doc_documents_stripe_free_and_core_authority(self):
        doc = (REPO_ROOT / 'docs/DISTRIBUTION.md').read_text(encoding='utf-8')
        self.assertIn('Stripe-free deployment compatibility', doc)
        self.assertIn('scripts/package-cli.py', doc)
        self.assertIn('packages/cli', doc)


if __name__ == '__main__':
    unittest.main()
