import os
from playwright.sync_api import sync_playwright,expect
with sync_playwright() as p:
 b=p.chromium.launch(channel="msedge")
 for width,height in [(1280,720),(390,844)]:
  page=b.new_page(viewport=dict(width=width,height=height))
  page.goto(os.environ.get('TABLE_URL','http://127.0.0.1:4197/catalog-table.html'))
  buttons=page.locator('.view-modes button')
  expect(buttons.first).to_have_attribute('aria-pressed','true')
  for i in [0,1,2,3,4,5,0]:
   btn=buttons.nth(i);btn.click();expect(btn).to_have_attribute('aria-pressed','true')
   box=page.locator('#table-frame').bounding_box();assert abs(box['width']/box['height']-[16/9,9/16,1][i%3])<.01,(i,box)
   assert page.evaluate('Boolean(document.fullscreenElement)')==(i>=3)
   assert page.locator('details').count()==0
   assert page.locator('#one').is_visible()
  page.click('#deal');page.locator('#ready-seats button').first.click();page.locator('#ready-seats button').last.click()
  expect(page.locator('#status')).to_contain_text('coin flip');page.get_by_role('button',name='Go first').click()
  for i in range(6):
   buttons.nth(i).click();expect(page.locator('#actions')).to_be_visible();assert page.locator('details').count()==0
  print(width,height,'six modes, live controls and ratios passed');page.close()
 b.close()

