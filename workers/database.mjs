// The synchronous subset used by lib/store.mjs. Statement text is always
// supplied by the store, and user-provided values are bound separately.
export function durableDatabase(storage) {
  const { sql } = storage;
  return {
    exec(query) { sql.exec(query); },
    pragma(name) { return sql.exec('PRAGMA ' + name).toArray(); },
    transaction(fn) {
      const run = (...args) => storage.transactionSync(() => fn(...args));
      run.immediate = run;
      return run;
    },
    prepare(query) {
      const names = [];
      const statement = query.replace(/@(\w+)/g, (_, key) => {
        names.push(key);
        return '?';
      });
      function execute(args) {
        const values = names.length ? names.map(key => args[0][key]) : args;
        try {
          return sql.exec(statement, ...values);
        } catch (error) {
          if (error.message.includes('SQLITE_CONSTRAINT_UNIQUE')) error.code = 'SQLITE_CONSTRAINT_UNIQUE';
          throw error;
        }
      }
      return {
        all(...args) { return execute(args).toArray(); },
        get(...args) { return execute(args).toArray()[0]; },
        run(...args) {
          const changes = execute(args).rowsWritten;
          return {
            changes,
            get lastInsertRowid() { return sql.exec('SELECT last_insert_rowid() AS id').one().id; }
          };
        }
      };
    },
    close() {}
  };
}
