// Release independent owners in order, reporting any failures only after
// all remaining cleanup paths (including the state lease) have run.
export class Shutdown {
  private errors: unknown[] = [];
  async attempt(job: () => unknown) {
    try { await job(); } catch (error) { this.errors.push(error); }
  }
  check() {
    if (this.errors.length) throw new AggregateError(this.errors, 'Some shutdown steps could not be confirmed.');
  }
}
