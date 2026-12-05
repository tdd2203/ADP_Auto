# Builds emails.xlsx, the fixture of email-file.browser.test.js, with openpyxl (a real spreadsheet writer, not the
# test's own zip code). Invented example.com data only; the password column holds a fake marker string.
#   python3 src/ui/fixtures/make-emails-xlsx.py
import os
from openpyxl import Workbook

wb = Workbook()
ws = wb.active
ws.title = 'Accounts'
ws.append(['name', 'password', 'proxy', 'note'])
ws.append(['Alice@Example.com', 'FAKE-Pw-7731qz', '203.0.113.9:8080:user:FAKE-Pw-7731qz', 'first'])
ws.append(['  bob@example.com ', 'FAKE-Pw-7731qz', None, None])
ws.append(['alice@example.com', 'FAKE-Pw-7731qz', None, 'repeat in the file'])
ws.append(['not an email', 'FAKE-Pw-7731qz', None, None])
ws.append(['carol@example.com', None, None, None])
other = wb.create_sheet('Second')
other.append(['name'])
other.append(['zed@example.com'])
wb.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'emails.xlsx'))
