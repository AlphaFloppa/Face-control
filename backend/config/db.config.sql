CREATE TABLE "user" (
    id UUID PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    surname VARCHAR(200) NOT NULL,
    Confirmed BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE emb (
    userid UUID REFERENCES "user"(id) ON DELETE CASCADE,
    emb vector(512) NOT NULL
);

CREATE TABLE location (
    id UUID PRIMARY KEY,
    name VARCHAR(200)
);

CREATE TABLE permission (
    userid UUID REFERENCES "user"(id) ON DELETE CASCADE,
    locationid UUID REFERENCES location(id) ON DELETE CASCADE,
    PRIMARY KEY (userid, locationid)
);

CREATE TABLE identify_logs (
    id UUID PRIMARY KEY,
    userid UUID REFERENCES "user"(id) ON DELETE SET NULL,
    roomid UUID REFERENCES location(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL,
    similarity DOUBLE PRECISION,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
