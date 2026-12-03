package com.malvinas.reportes.audit;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.regex.Pattern;

/** Utilidades compartidas del modulo de auditoria. */
final class AuditSql {

    private static final Pattern IDENT = Pattern.compile("[a-z_][a-z0-9_]*");

    private AuditSql() {}

    /** schema.tabla entre comillas; solo acepta identificadores simples (vienen del catalogo, no del usuario). */
    static String qualified(String schema, String table) {
        if (!IDENT.matcher(schema).matches() || !IDENT.matcher(table).matches()) {
            throw new IllegalArgumentException("Identificador no permitido: " + schema + "." + table);
        }
        return "\"" + schema + "\".\"" + table + "\"";
    }

    static String sha256(byte[] data) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
