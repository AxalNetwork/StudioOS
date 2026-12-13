"""#10239: audit accepts real passes and fails closed on incomplete evidence."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET

spec = importlib.util.spec_from_file_location('reporter', Path(__file__).with_name('backend_pytest_report.py'))
reporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reporter)


def fixture():
    ids = [f'{file}::test_case' for file in reporter.FILES]
    audit = {'collected': ids, 'functions': {file: (59 if i == 0 else 1) for i, file in enumerate(reporter.FILES)},
             'deselected': 0, 'collection_errors': 0, 'exitstatus': 0,
             'reports': [{'id': key, 'when': phase, 'outcome': 'passed'} for key in ids for phase in ('setup', 'call', 'teardown')]}
    xml = ET.Element('testsuite')
    for key in ids:
        ET.SubElement(xml, 'testcase', classname=key.split('::')[0][:-3].replace('/', '.'), name='test_case')
    return audit, xml


class AuditTests(unittest.TestCase):
    def test_complete_pass(self):
        audit, xml = fixture()
        result = reporter.reconcile(audit, xml)
        self.assertEqual((result['collected'], result['completed'], result['call_executed'], result['passed']), (11, 11, 11, 11))

    def test_reported_failure_is_not_a_pass(self):
        audit, xml = fixture()
        audit['reports'][1]['outcome'] = 'failed'
        audit['exitstatus'] = 1
        ET.SubElement(xml[0], 'failure')
        result = reporter.reconcile(audit, xml)
        self.assertEqual((result['failed'], result['passed']), (1, 10))

    def test_setup_error_does_not_claim_executed_body(self):
        audit, xml = fixture()
        audit['reports'][0]['outcome'] = 'failed'
        del audit['reports'][1]
        ET.SubElement(xml[0], 'error')
        result = reporter.reconcile(audit, xml)
        self.assertEqual((result['errors'], result['call_executed'], result['completed']), (1, 10, 11))

    def test_missing_skip_deselected_duplicate_and_forged_evidence(self):
        original, original_xml = fixture()
        mutations = [lambda a, x: a['collected'].pop(), lambda a, x: a['reports'].pop(),
                     lambda a, x: a.update(deselected=1), lambda a, x: a.update(collection_errors=1),
                     lambda a, x: a['reports'].append(a['reports'][0]),
                     lambda a, x: a['collected'].append(a['collected'][0]),
                     lambda a, x: a['reports'][1].update(outcome='skipped'),
                     lambda a, x: x[0].set('name', 'forged'), lambda a, x: x.remove(x[0]),
                     lambda a, x: ET.SubElement(x[0], 'skipped'),
                     lambda a, x: a['functions'].update({reporter.FILES[0]: 1}),
                     lambda a, x: a['reports'][1].update(outcome='failed')]
        for index, mutate in enumerate(mutations):
            with self.subTest(index=index):
                audit, xml = deepcopy(original), deepcopy(original_xml)
                mutate(audit, xml)
                with self.assertRaises(AssertionError):
                    reporter.reconcile(audit, xml)


if __name__ == '__main__':
    unittest.main()
