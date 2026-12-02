CREATE TABLE costco_product_subcategories (
 item_number VARCHAR(160) PRIMARY KEY,
 name VARCHAR(200) NOT NULL,
 subcategory VARCHAR(160),
 product_url VARCHAR(1000),
 checked_at DATETIME(3) NOT NULL,
 INDEX costco_subcategory (subcategory)
) ENGINE=InnoDB
