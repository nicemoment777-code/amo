import unittest
from print_order import grouped_print_order, article_text, product_count, printable_article_text

def item(id, text, created=0):
    return {'id':id, 'composition':text, 'createdAt':created}

class PrintOrderTests(unittest.TestCase):
    def test_primary_printer_handles_all_carriers_and_article_sets(self):
        from printer_routing import primary_printer,PrinterRoutingError
        for service in ('yandex','cdek','unknown'):
            for composition in ('(A)','(B); (C)','(NEW_SKU)'):
                self.assertEqual(primary_printer({'composition':composition,'deliveryService':service},'Chosen printer'),'Chosen printer')
        with self.assertRaises(PrinterRoutingError):primary_printer({'composition':'(A)'},'')
        with self.assertRaises(ValueError):primary_printer({'composition':'Нет артикула'},'Chosen printer')

    def test_groups_by_label_count_not_units(self):
        values = [item(1,'Товар (A) - 99'), item(2,'Товар (B) - 1'), item(3,'Товар (B) - 1')]
        self.assertEqual([v['id'] for v in grouped_print_order(values)], [2,3,1])

    def test_multiple_articles_form_one_group_regardless_of_order(self):
        values = [item(3,'(C)'),item(2,'(B); (A)'),item(1,'(A); (B)')]
        self.assertEqual([v['id'] for v in grouped_print_order(values)], [1,2,3])

    def test_equal_groups_use_oldest_order_and_keep_group_together(self):
        values = [item(1,'(A)',10),item(2,'(B)',1),item(3,'(A)',2),item(4,'(B)',11)]
        self.assertEqual([v['id'] for v in grouped_print_order(values)], [2,4,3,1])

    def test_product_count_multiplies_explicit_quantity_and_ignores_years(self):
        self.assertEqual(product_count('Товар (A_2027) - 99; Другой (2_Red-Blue_2027) - 3'),105)
        self.assertEqual(product_count('(2-A-B); (2_C-D)'),4)
        with self.assertRaises(ValueError): product_count('Без артикула')

    def test_same_colour_quantities_and_price_formats(self):
        for amount in (1,2,3,4,10):
            for suffix in (f', шт - {amount}',f', шт - {amount}x6800 = 68000',f' - {amount};'):
                self.assertEqual(product_count('(1_red_2027)'+suffix),amount)
                self.assertEqual(product_count('(2_Red-Blue_2027)'+suffix),2*amount)
                self.assertEqual(printable_article_text('(1_red_2027)'+suffix),'; '.join(['1_red']*amount))
                self.assertEqual(printable_article_text('(2_Red-Blue_2027)'+suffix),'; '.join(['2_Red-Blue']*amount))
        self.assertEqual(product_count('(A), шт - 2; Другой товар (B), шт - 3'),5)
        self.assertEqual(product_count('(A); цена 2027 рублей'),1)
        with self.assertRaises(ValueError):product_count('(A), шт - 0')

    def test_year_is_hidden_only_in_printed_text(self):
        original='(2_Red-Blue_2027); (1_lime-2027); (A_2028)'
        self.assertEqual(printable_article_text(original),'2_Red-Blue; 1_lime; A_2028')
        self.assertIn('2027',article_text(original))
        self.assertEqual(product_count(original),4)
        self.assertEqual(grouped_print_order([item(1,original)])[0]['composition'],original)

    def test_missing_articles_are_not_silently_printed(self):
        with self.assertRaises(ValueError):
            grouped_print_order([item(1,'Без артикула')])
        self.assertEqual(article_text('Товар ( A ) - 2; Другой (B) - 1'), 'A; B')

if __name__ == '__main__':
    unittest.main()
