-- pgvector: adds the vector type, distance operators and HNSW/IVFFlat indexes (added by hand).
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "PropertyType" AS ENUM ('APARTMENT', 'HOUSE');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('SALE', 'RENT');

-- CreateEnum
CREATE TYPE "EnergyClass" AS ENUM ('A', 'B', 'C', 'D', 'E', 'F', 'G');

-- CreateTable
CREATE TABLE "listings" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "address" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "postal_code" TEXT NOT NULL,
    "square_meters" INTEGER NOT NULL,
    "property_type" "PropertyType" NOT NULL,
    "transaction_type" "TransactionType" NOT NULL,
    "rooms" INTEGER NOT NULL,
    "bedrooms" INTEGER NOT NULL,
    "bathrooms" INTEGER NOT NULL,
    "energy_class" "EnergyClass" NOT NULL,
    "has_balcony" BOOLEAN NOT NULL,
    "has_garden" BOOLEAN NOT NULL,
    "has_parking" BOOLEAN NOT NULL,
    "has_pool" BOOLEAN NOT NULL,
    "has_elevator" BOOLEAN NOT NULL,
    "embedding" vector(1024),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "listings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "listings_city_price_idx" ON "listings"("city", "price");

-- Approximate nearest-neighbour index for cosine distance (<=>), added by hand:
-- Prisma cannot declare an index on an Unsupported column.
CREATE INDEX "listings_embedding_hnsw_idx" ON "listings" USING hnsw ("embedding" vector_cosine_ops);
