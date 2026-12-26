// The value a pan drives, as both gesture hosts compute it with the shipped rules. One command per line:
//   attach <ints> | <floats>   the batch `attachPanGesture` sent
//   drag <startDx> <dx>        a pan activated at `startDx` and lifted at `dx`; prints the driven value
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "rules/RulesJniPack.h"

using namespace expo::sveltecore;

int main() {
  gesture::SpecStore store;
  float value = 0.f;
  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream in(line);
    std::string word;
    in >> word;
    if (word == "attach") {
      std::vector<int32_t> ints;
      std::vector<float> floats;
      while (in >> word && word != "|") ints.push_back(std::stoi(word));
      while (in >> word) floats.push_back(std::strtof(word.c_str(), nullptr));
      store.clear();
      if (!store.applyBatch(ints.data(), ints.size(), floats.data(), floats.size())) return 1;
      value = 0.f;
    } else {
      float startDx = 0.f, dx = 0.f;
      in >> startDx >> dx;
      int32_t outInts[jni_pack::kGesturePanDriveInts];
      float outFloats[jni_pack::kGesturePanDriveFloats];
      jni_pack::evalGesturePanDrivePacked(store.specs[0], value, 0.f, dx, 0.f, startDx, 0.f, 0, outInts, outFloats);
      value = outFloats[0];
      std::cout << value << '\n';
    }
  }
}
