import unittest
from order_workflow import workflow_status,workflow_groups
from orders_model import matches_order_number

class WorkflowTests(unittest.TestCase):
    def test_pickup_clock_and_priority(self):
        item={'deliveryStage':'pickup','pickupAt':100,'confirmed':True}
        self.assertEqual(workflow_status(item,216099),'pickup')
        self.assertEqual(workflow_status(item,216100),'waiting')
        self.assertEqual(workflow_status({**item,'pickupAt':None},999999),'pickup')
        self.assertEqual(workflow_status({'printError':True}),'errors')
        self.assertEqual(workflow_status({'hasLabel':False,'skus':['A']}),'new')
        self.assertEqual(workflow_status({'confirmed':True,'printError':True}),'printed')
    def test_search_contact_article_and_numbers(self):
        item={'id':123456,'trackingNumber':'001-889-772','composition':'Товар (RED)','searchText':'Фёдоров Иван\n+7 (900) 123-45-67\norder@example.test'}
        for query in ['федоров','Red','900123','1889','example.test']:self.assertTrue(matches_order_number(item,query),query)
        self.assertFalse(matches_order_number(item,'Red999'))
    def test_chronological_across_articles(self):
        cards=[{'id':i,'createdAt':at,'skus':(sku,),'hasLabel':True} for i,at,sku in [(1,100,'A'),(2,200,'B'),(3,100,'C')]]
        self.assertEqual([g['items'][0]['id'] for g in workflow_groups(cards,'new')],[2,3,1])
