/* ========================================
   DNALLM Mark Data Loading Utilities
   ======================================== */

const DataAPI = {
  /**
   * Get color for model based on its index or name
   * @param {string} modelName - Model name
   * @param {number} index - Model index
   * @returns {string} Color hex code
   */
  getColorForModel(modelName, index = 0) {
    const colorPalette = [
      '#F97316', '#06B6D4', '#8B5CF6', '#10B981', '#EF4444',
      '#F59E0B', '#EC4899', '#14B8A6', '#3B82F6', '#A855F7',
      '#64748B', '#1E40AF', '#7C3AED', '#059669', '#0891B2'
    ];
    return colorPalette[index % colorPalette.length];
  }
};

export default DataAPI;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = DataAPI;
}
