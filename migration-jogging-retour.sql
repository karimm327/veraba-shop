-- Retour du Jogging Varenba gris (n° 11). À lancer UNE fois sur Aiven, après les autres.
INSERT INTO products (id, nom, description, prix, sku, image) VALUES
  (11, 'Jogging Varenba', 'Coupe droite', 3499, 'JG-VB', 'jogging-gris.webp')
ON DUPLICATE KEY UPDATE nom = VALUES(nom), image = VALUES(image);
INSERT IGNORE INTO product_couleurs (product_id, couleur, hex, image, ordre) VALUES (11, 'Gris', '#9a9a9a', 'jogging-gris.webp', 1);
INSERT INTO product_variants (product_id, couleur, taille, stock)
SELECT 11, 'Gris', t.taille, 5 FROM (SELECT 'XS' AS taille UNION ALL SELECT 'S' UNION ALL SELECT 'M' UNION ALL SELECT 'L' UNION ALL SELECT 'XL' UNION ALL SELECT 'XXL') t
WHERE NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = 11 AND v.taille = t.taille);
