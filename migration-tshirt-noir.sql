-- Nouvelle photo du T-shirt noir (à lancer UNE fois sur Aiven, après les autres)
UPDATE products SET image = 'tshirt-noir.webp' WHERE id = 1;
UPDATE product_couleurs SET image = 'tshirt-noir.webp' WHERE product_id = 1 AND couleur = 'Noir';
