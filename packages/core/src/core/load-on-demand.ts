/** For a module that takes long to load or that needs an account, and that most commands never use. */
export function loadOnDemand<Module>(load: () => Promise<Module>): Promise<Module> {
  return load();
}
