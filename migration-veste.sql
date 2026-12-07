-- =====================================================================
-- Veste zippée Varenba : Gris / Noir, tailles XS à XXL
-- À lancer UNE fois sur Aiven, APRÈS migration-chaussettes.sql.
-- Prix d'exemple : 44,99 € (4499 centimes) → à ajuster.
-- =====================================================================
INSERT INTO products (id, nom, description, prix, sku, image) VALUES
  (24, 'Veste zippée Varenba', 'Capuche et zip intégral', 4499, 'VZ-VB', 'veste-zip-noir.webp')
ON DUPLICATE KEY UPDATE nom = VALUES(nom);

INSERT IGNORE INTO product_couleurs (product_id, couleur, hex, image, ordre) VALUES
  (24, 'Noir', '#111111', 'veste-zip-noir.webp', 1),
  (24, 'Gris', '#9a9a9a', 'veste-zip-gris.webp', 2);

INSERT INTO product_variants (product_id, couleur, taille, stock)
SELECT 24, pc.couleur, t.taille, 5 FROM product_couleurs pc
CROSS JOIN (SELECT 'XS' AS taille UNION ALL SELECT 'S' UNION ALL SELECT 'M' UNION ALL SELECT 'L' UNION ALL SELECT 'XL' UNION ALL SELECT 'XXL') t
WHERE pc.product_id = 24
  AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = 24 AND v.couleur = pc.couleur AND v.taille = t.taille);
