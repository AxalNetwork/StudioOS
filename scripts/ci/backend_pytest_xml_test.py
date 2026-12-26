"""#10239: safe JUnit parsing accepts real reports and rejects hostile XML."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import ParseError
from scripts.ci.backend_pytest_report import read_junit


class ParserTests(unittest.TestCase):
    def parse(self, contents):
        with TemporaryDirectory(prefix='backend-xml-10239-') as directory:
            path = Path(directory) / 'junit.xml'
            path.write_text(contents)
            return read_junit(path)

    def test_valid_junit_preserves_identity_and_outcome(self):
        xml = self.parse('<?xml version="1.0"?><testsuites><testsuite><testcase classname="synthetic" name="test_one"><failure message="expected"/></testcase></testsuite></testsuites>')
        cases = list(xml.iter('testcase'))
        self.assertEqual(len(cases), 1)
        self.assertEqual(cases[0].get('classname'), 'synthetic')
        self.assertEqual(cases[0].get('name'), 'test_one')
        self.assertEqual(cases[0].find('failure').get('message'), 'expected')

    def test_dtd_internal_external_and_parameter_entities_are_rejected(self):
        for payload in [
            '<!DOCTYPE testsuite><testsuite/>',
            '<!DOCTYPE testsuite [<!ENTITY a "amplified"><!ENTITY b "&a;&a;&a;">]><testsuite>&b;</testsuite>',
            '<!DOCTYPE testsuite [<!ENTITY leak SYSTEM "file:///never-read-private-data">]><testsuite>&leak;</testsuite>',
            '<!DOCTYPE testsuite SYSTEM "https://example.invalid/never-fetch"><testsuite/>',
            '<!DOCTYPE testsuite [<!ENTITY % remote SYSTEM "https://example.invalid/never-fetch">%remote;]><testsuite/>',
        ]:
            with self.subTest(payload=payload):
                with self.assertRaises(DefusedXmlException):
                    self.parse(payload)

    def test_malformed_and_missing_reports_cannot_pass(self):
        with self.assertRaises(ParseError):
            self.parse('<testsuite>')
        with TemporaryDirectory(prefix='backend-missing-10239-') as directory:
            with self.assertRaises(FileNotFoundError):
                read_junit(Path(directory) / 'missing.xml')


if __name__ == '__main__':
    unittest.main()
